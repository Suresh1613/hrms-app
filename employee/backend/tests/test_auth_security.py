"""Auth hardening regressions: account gate, password change, refresh race, lockout, TOTP replay, WebSocket re-validation.
Scratch accounts CGS-0991..0993 (seed password Welcome@2026) are restored in `finally`; enforce_mfa is only ever
switched on inside a rolled-back transaction, so parallel users of the live database are unaffected."""
import asyncio
from datetime import timedelta

import httpx
import jwt
import pyotp
from fastapi import WebSocketDisconnect
from sqlalchemy import text

from app.core.common import DEFAULT_LIMIT, WS_AI_LIMIT, limiter, ws_ai_allowed
from app.core.config import settings
from app.core.db import DB, engine, set_context, system_tx
from app.core.security import create_access_token, now_utc, sha256, totp_step
from app.main import app, ws_employee
from app.routers.auth import load_profile, password_problem

from .conftest import bearer, login

SEED_PW, NEW_PW = "Welcome@2026", "N3w&Stronger-Pass"
LOGIN = "/api/v1/auth/login"


def new_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def scratch_user(emp_code: str) -> dict:
    """Seeded accounts must change the shared first-login password; a scratch account starts past that step."""
    async with system_tx() as db:
        u = await db.one("SELECT u.id, u.email, u.password_hash, u.must_change_password FROM users u"
                         " JOIN employees e ON e.id = u.employee_id WHERE e.emp_code = :c", c=emp_code)
        await db.exec("UPDATE users SET must_change_password = false WHERE id = :u", u=u["id"])
        return u


async def restore(u: dict) -> None:
    async with system_tx() as db:
        await db.exec("UPDATE users SET password_hash = :h, must_change_password = :m, mfa_enabled = false,"
                      " failed_logins = 0, locked_until = NULL WHERE id = :u", h=u["password_hash"], m=u["must_change_password"], u=u["id"])
        await db.exec("DELETE FROM mfa_secrets WHERE user_id = :u", u=u["id"])


def test_password_policy():
    for weak in ("Sh0rt!pass", "alllowercase1!", "ALLUPPERCASE1!", "NoDigitsHere!!", "NoSymbols12345"):
        assert password_problem(weak), weak
    assert password_problem(NEW_PW) is None


def test_totp_step_rejects_non_ascii():
    assert totp_step(pyotp.random_base32(), "١٢٣٤٥٦") is None


async def test_forced_password_change_gate_and_change():
    u = await scratch_user("CGS-0993")
    try:
        async with system_tx() as db:
            await db.exec("UPDATE users SET must_change_password = true WHERE id = :u", u=u["id"])
        creds = {"email": u["email"], "password": SEED_PW}
        async with new_client() as other, new_client() as c:
            assert (await other.post(LOGIN, json=creds)).status_code == 200      # a second session to be revoked
            tok = (await c.post(LOGIN, json=creds)).json()
            assert tok["user"]["must_change_password"] is True and tok["user"]["mfa_setup_required"] is False
            h = bearer(tok)
            r = await c.get("/api/v1/profile", headers=h)
            assert r.status_code == 403 and r.json()["detail"].startswith("PASSWORD_CHANGE_REQUIRED")
            assert (await c.get("/api/v1/auth/me", headers=h)).json()["must_change_password"] is True
            assert (await c.get("/api/v1/ai/status")).status_code == 401          # AI status needs a login now
            for cur, new in (("not-my-password", NEW_PW), (SEED_PW, "weakpassword"), (SEED_PW, SEED_PW)):
                r = await c.post("/api/v1/auth/password", headers=h, json={"current_password": cur, "new_password": new})
                assert r.status_code == 400, (cur, new, r.text)
            r = await c.post("/api/v1/auth/password", headers=h, json={"current_password": SEED_PW, "new_password": NEW_PW})
            assert r.status_code == 200 and r.json()["ok"] is True and r.json()["user"]["must_change_password"] is False
            assert (await c.get("/api/v1/profile", headers=bearer(r.json()))).status_code == 200
            ref = await c.post("/api/v1/auth/refresh")                             # this browser's re-issued cookie
            assert ref.status_code == 200 and ref.json()["user"]["must_change_password"] is False
            assert (await other.post("/api/v1/auth/refresh")).status_code == 401   # every other session revoked
            assert (await c.post(LOGIN, json={"email": u["email"], "password": NEW_PW})).status_code == 200
    finally:
        await restore(u)


async def test_mfa_setup_required_flag_and_gate(client):
    tok = await login(client, "employee")
    assert tok["user"]["mfa_setup_required"] is False and tok["user"]["must_change_password"] is False
    async with engine.connect() as c:          # enforce_mfa exists only inside this rolled-back transaction
        tx = await c.begin()
        await set_context(c, None, None, "SYSTEM")
        await c.execute(text("UPDATE org_settings SET value = jsonb_set(value, '{enforce_mfa}', 'true') WHERE key = 'security'"))
        prof = await load_profile(DB(c), tok["user"]["user_id"])
        await tx.rollback()
    assert prof["mfa_setup_required"] is True
    h = {"Authorization": f"Bearer {create_access_token(prof)}"}
    r = await client.get("/api/v1/attendance/today", headers=h)
    assert r.status_code == 403 and r.json()["detail"].startswith("MFA_SETUP_REQUIRED")
    assert (await client.get("/api/v1/auth/me", headers=h)).status_code == 200


async def test_totp_replay_recovery_reuse_and_mfa_lockout():
    u = await scratch_user("CGS-0992")
    creds = {"email": u["email"], "password": SEED_PW}
    try:
        async with new_client() as c:
            h = bearer((await c.post(LOGIN, json=creds)).json())
            setup = (await c.post("/api/v1/auth/mfa/setup", headers=h)).json()
            totp = pyotp.TOTP(setup["secret"])
            code = totp.now()
            en = await c.post("/api/v1/auth/mfa/enable", headers=h, json={"code": code})
            assert en.status_code == 200 and en.json()["user"]["mfa_enabled"] is True and en.json()["access_token"]

            async def verify(c_: str) -> int:
                mfa = (await c.post(LOGIN, json=creds)).json()["mfa_token"]
                return (await c.post("/api/v1/auth/mfa/verify", json={"mfa_token": mfa, "code": c_})).status_code

            assert await verify(code) == 401                             # code already spent by /mfa/enable
            rc = setup["recovery_codes"][0]
            assert await verify(rc) == 200 and await verify(rc) == 401   # recovery codes are single-use
            now = totp.timecode(now_utc())
            live = {totp.generate_otp(s) for s in (now - 1, now, now + 1)}
            wrong = next(f"{n:06d}" for n in range(1000) if f"{n:06d}" not in live)
            for _ in range(4):                                           # 1 failure so far, 4 more -> locked
                assert await verify(wrong) == 401
            assert (await c.post(LOGIN, json=creds)).status_code == 423
    finally:
        await restore(u)


async def refresh_with(cookie: str) -> tuple[int, str | None]:
    async with new_client() as x:
        x.cookies.set(settings.refresh_cookie, cookie)
        r = await x.post("/api/v1/auth/refresh")
        return r.status_code, r.cookies.get(settings.refresh_cookie)


async def test_concurrent_refresh_cannot_fork_the_family():
    async with new_client() as c:
        await c.post(LOGIN, json={"email": "employee@creativegeniussolutions.in", "password": "Cgs@Demo2026!"})
        cookie = c.cookies.get(settings.refresh_cookie)
    results = await asyncio.gather(*(refresh_with(cookie) for _ in range(4)))
    statuses = [s for s, _ in results]
    assert statuses.count(200) == 1 and set(statuses) <= {200, 409}, statuses   # no fork, losers get 409
    winner = next(ck for s, ck in results if s == 200)
    status, winner2 = await refresh_with(winner)                                 # the winner's session survived
    assert status == 200
    async with system_tx() as db:                                                # replay after the grace window
        await db.exec("UPDATE refresh_tokens SET used_at = now() - interval '1 minute' WHERE token_hash = :h",
                      h=sha256(cookie))
    assert (await refresh_with(cookie))[0] == 401                                # = reuse: whole family revoked
    assert (await refresh_with(winner2))[0] == 401



async def test_refresh_rejected_after_session_idle_minutes():
    async with new_client() as c:
        await c.post(LOGIN, json={"email": "employee@creativegeniussolutions.in", "password": "Cgs@Demo2026!"})
        cookie = c.cookies.get(settings.refresh_cookie)
    async with system_tx() as db:
        idle = await db.val("SELECT (value->>'session_idle_minutes')::int FROM org_settings WHERE key = 'security'")
        await db.exec("UPDATE refresh_tokens SET issued_at = now() - make_interval(mins => :m) WHERE token_hash = :h",
                      m=(idle or 0) + settings.access_token_expire_minutes + 1, h=sha256(cookie))
    assert (await refresh_with(cookie))[0] == (401 if idle else 200)

async def test_login_waits_for_and_honours_a_lock_set_concurrently():
    """An attempt in flight must not slip past a lock that another attempt sets (users row FOR NO KEY UPDATE)."""
    u = await scratch_user("CGS-0989")
    try:
        async with engine.connect() as conn:
            tx = await conn.begin()
            await set_context(conn, None, None, "SYSTEM")
            await conn.execute(text("UPDATE users SET failed_logins = 5, locked_until = now() + interval '15 minutes'"
                                    " WHERE id = :u"), {"u": u["id"]})          # uncommitted: like a 5th failure in flight
            async with new_client() as c:
                pending = asyncio.create_task(c.post(LOGIN, json={"email": u["email"], "password": SEED_PW}))
                await asyncio.sleep(1.0)
                assert not pending.done()                                        # blocked on the row lock
                await tx.commit()
                assert (await asyncio.wait_for(pending, 30)).status_code == 423
    finally:
        await restore(u)


async def test_lockout_is_decided_in_sql_and_restarts_after_expiry():
    u = await scratch_user("CGS-0991")
    bad, good = {"email": u["email"], "password": "wrong-password"}, {"email": u["email"], "password": SEED_PW}
    try:
        async with system_tx() as db:   # an expired lock with a saturated counter (the old permanent-relock state)
            await db.exec("UPDATE users SET failed_logins = 5, locked_until = now() - interval '1 minute' WHERE id = :u", u=u["id"])
        async with new_client() as c:
            assert (await c.post(LOGIN, json=bad)).status_code == 401
            async with system_tx() as db:
                row = await db.one("SELECT failed_logins, locked_until FROM users WHERE id = :u", u=u["id"])
            assert row == {"failed_logins": 1, "locked_until": None}     # one attempt no longer re-locks
            assert (await c.post(LOGIN, json=good)).status_code == 200    # success resets the counter
            statuses = await asyncio.gather(*(c.post(LOGIN, json=bad) for _ in range(6)))   # concurrent burst
            assert {r.status_code for r in statuses} <= {401, 423}
            assert (await c.post(LOGIN, json=good)).status_code == 423
    finally:
        await restore(u)


# ---------- WebSocket re-validation + Copilot rate limit (driven through the real handler) ----------
class FakeWS:
    def __init__(self, token: str, origin: str | None = None):
        self.headers = {"origin": origin} if origin else {}
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.inbox.put_nowait({"type": "auth", "token": token})   # first frame authenticates (never the URL)
        self.sent: list[dict] = []
        self.closed: int | None = None

    async def accept(self) -> None:
        pass

    async def close(self, code: int = 1000) -> None:
        self.closed = code

    async def send_json(self, m: dict) -> None:
        self.sent.append(m)

    async def receive_json(self) -> dict:
        m = await self.inbox.get()
        if m is None:
            raise WebSocketDisconnect()
        return m


def ws_token(user: dict, seconds: int = 60, **claims) -> str:
    payload = {"sub": str(user["user_id"]), "emp": user["employee_id"], "role": user["role"], "email": user["email"],
               "aud": settings.portal, "typ": "access", "exp": now_utc() + timedelta(seconds=seconds), **claims}
    return jwt.encode(payload, settings.jwt_secret_key, algorithm="HS256")


async def test_ws_closes_4401_when_token_expires(client):
    user = (await login(client, "employee"))["user"]
    ws = FakeWS(ws_token(user, seconds=2))
    await asyncio.wait_for(ws_employee(ws), 10)          # silent client: the timer must fire
    assert ws.sent[0]["type"] == "hello" and ws.closed == 4401


async def test_ws_refuses_stale_role_and_gated_tokens(client):
    user = (await login(client, "employee"))["user"]
    for tok in (ws_token(user, role="TEAM_LEAD"), ws_token(user, must_change_password=True),
                ws_token(user, mfa_setup_required=True)):
        ws = FakeWS(tok)
        await asyncio.wait_for(ws_employee(ws), 10)
        assert ws.closed == 4401 and not ws.sent


async def test_ws_refuses_foreign_origin_and_missing_auth_frame(client):
    user = (await login(client, "employee"))["user"]
    ws = FakeWS(ws_token(user), origin="http://localhost:5999")    # some other localhost app
    await asyncio.wait_for(ws_employee(ws), 10)
    assert ws.closed == 4401 and not ws.sent
    ws = FakeWS(ws_token(user), origin=settings.origins[0])         # our own UI is fine
    ws.inbox.put_nowait(None)
    await asyncio.wait_for(ws_employee(ws), 10)
    assert ws.sent[0]["type"] == "hello"
    ws = FakeWS("")
    ws.inbox = asyncio.Queue()
    ws.inbox.put_nowait({"type": "chat", "message": "hi"})            # first frame is not auth
    await asyncio.wait_for(ws_employee(ws), 10)
    assert ws.closed == 4401 and not ws.sent


async def test_ws_chat_is_rate_limited_per_user(client):
    user = (await login(client, "employee"))["user"]
    ws = FakeWS(ws_token(user))
    limiter.enabled = True
    try:
        while ws_ai_allowed(user["user_id"]):             # spend the AI_LIMIT budget
            pass
        ws.inbox.put_nowait({"type": "chat", "message": "hello", "request_id": "r1"})
        ws.inbox.put_nowait(None)
        await asyncio.wait_for(ws_employee(ws), 10)
        assert [m["type"] for m in ws.sent[1:]] == ["token", "done"]
        assert ws.sent[1]["text"] == "Too many requests - slow down" and ws.sent[2]["request_id"] == "r1"
    finally:
        limiter.enabled = False
        limiter.limiter.clear(WS_AI_LIMIT, "ws-ai", str(user["user_id"]))


async def test_ws_chat_failure_still_ends_with_done(client, monkeypatch):
    import app.main as main
    user = (await login(client, "employee"))["user"]

    async def boom(*a):
        raise RuntimeError("chat failed")

    monkeypatch.setattr(main, "_ws_chat", boom)
    ws = FakeWS(ws_token(user))
    ws.inbox.put_nowait({"type": "chat", "message": "hello", "request_id": "r9"})
    ws.inbox.put_nowait(None)
    await asyncio.wait_for(ws_employee(ws), 10)
    assert [(m["type"], m.get("request_id")) for m in ws.sent[1:]] == [("token", "r9"), ("done", "r9")]


async def test_routes_without_their_own_limit_get_the_default(client):
    limiter.enabled = True
    try:
        n = int(DEFAULT_LIMIT.split("/")[0])
        codes = [(await client.get("/health")).status_code for _ in range(n + 1)]
        assert codes[:n] == [200] * n and codes[-1] == 429
    finally:
        limiter.enabled = False
        limiter.reset()

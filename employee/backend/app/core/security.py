"""Argon2id passwords, JWT access tokens, rotating refresh tokens with reuse detection, TOTP, RBAC guards."""
import asyncio
import hashlib
import hmac
import secrets
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import AsyncIterator, Callable

import jwt
import pyotp
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from fastapi import Depends, HTTPException, Request, WebSocket, WebSocketDisconnect, status

from .config import settings
from .db import DB, transaction

ph = PasswordHasher()  # argon2-cffi default type is Argon2id

ADMIN_ROLES = ("SUPER_ADMIN", "HR_MANAGER")
ALL_ROLES = ("SUPER_ADMIN", "HR_MANAGER", "TEAM_LEAD", "EMPLOYEE")


def hash_password(pw: str) -> str:
    return ph.hash(pw)


def verify_password(hashed: str, pw: str) -> bool:
    try:
        return ph.verify(hashed, pw)
    except (VerifyMismatchError, InvalidHashError):
        return False


def sha256(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


# ---------- access tokens ----------
def create_access_token(user: dict) -> str:
    """`user` is an auth profile row (user_id, employee_id, role, email + the two account-gate flags)."""
    payload = {
        "sub": str(user["user_id"]),
        "emp": user["employee_id"],
        "role": user["role"],
        "email": user["email"],
        "must_change_password": bool(user.get("must_change_password")),
        "mfa_setup_required": bool(user.get("mfa_setup_required")),
        "aud": settings.portal,
        "typ": "access",
        "iat": now_utc(),
        "exp": now_utc() + timedelta(minutes=settings.access_token_expire_minutes),
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm="HS256")


def create_mfa_challenge(user_id: int) -> str:
    payload = {"sub": str(user_id), "aud": settings.portal, "typ": "mfa", "exp": now_utc() + timedelta(minutes=5)}
    return jwt.encode(payload, settings.jwt_secret_key, algorithm="HS256")


def decode_token(token: str, typ: str = "access") -> dict:
    try:
        data = jwt.decode(token, settings.jwt_secret_key, algorithms=["HS256"], audience=settings.portal)
    except jwt.PyJWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token")
    if data.get("typ") != typ:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Wrong token type")
    return data


# ---------- refresh tokens (rotating, family-tracked) ----------
REFRESH_GRACE_SECONDS = 10
async def issue_refresh_token(db: DB, user_id: int, family_id: str | None = None, ua: str = "", ip: str = "") -> str:
    family_id = family_id or str(uuid.uuid4())
    exp = now_utc() + timedelta(days=settings.refresh_token_expire_days)
    token = jwt.encode(
        {"sub": str(user_id), "fam": family_id, "jti": secrets.token_hex(16), "aud": settings.portal, "exp": exp},
        settings.jwt_refresh_secret_key,
        algorithm="HS256",
    )
    await db.exec(
        "INSERT INTO refresh_tokens (user_id, family_id, token_hash, portal, expires_at, user_agent, ip)"
        " VALUES (:u, CAST(:f AS uuid), :h, :p, :e, :ua, :ip)",
        u=user_id, f=family_id, h=sha256(token), p=settings.portal, e=exp, ua=ua[:300], ip=ip,
    )
    return token


async def rotate_refresh_token(db: DB, token: str, ua: str = "", ip: str = "") -> tuple[dict, str]:
    """Returns (user, new_refresh_token). Reuse of a spent token revokes the whole family.
    The spend is one atomic UPDATE, so concurrent presentations of one token can never fork the family:
    exactly one wins; a loser within REFRESH_GRACE_SECONDS gets 409, any later presentation is reuse."""
    try:
        data = jwt.decode(token, settings.jwt_refresh_secret_key, algorithms=["HS256"], audience=settings.portal)
    except jwt.PyJWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid refresh token")
    h = sha256(token)
    row = await db.one("UPDATE refresh_tokens SET used_at = now() WHERE token_hash = :h AND used_at IS NULL"
                       " AND revoked_at IS NULL AND expires_at > now() RETURNING *", h=h)
    if not row:
        # just_used compares arrival times (both now() = transaction start), so a slow server cannot push a
        # genuinely concurrent loser out of the grace window
        row = await db.one("SELECT *, used_at > now() - interval '%d seconds' AS just_used FROM refresh_tokens"
                           " WHERE token_hash = :h" % REFRESH_GRACE_SECONDS, h=h)
        if not row:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Unknown refresh token")
        if not row["used_at"] and not row["revoked_at"]:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Refresh token expired")
        if not row["revoked_at"] and row["just_used"]:
            # a concurrent refresh (second tab, double submit) lost the race: it gets no token, but the
            # winner's successor stays valid instead of the whole family being revoked
            raise HTTPException(status.HTTP_409_CONFLICT, "Session was just refreshed by another request - retry")
        await db.exec(
            "UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = :f AND revoked_at IS NULL", f=row["family_id"]
        )
        await db.exec(
            "INSERT INTO audit_logs (actor_user_id, portal, action, entity, details)"
            " VALUES (:u, :p, 'REFRESH_TOKEN_REUSE', 'refresh_tokens', jsonb_build_object('family', CAST(:f AS text)))",
            u=row["user_id"], p=settings.portal, f=str(row["family_id"]),
        )
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Refresh token reuse detected - session revoked")
    # org_settings.security.session_idle_minutes: each refresh rotates the token, so issued_at is the last refresh;
    # the access token it produced covered another access_token_expire_minutes of activity.
    idle = await db.val("SELECT (value->>'session_idle_minutes')::int FROM org_settings WHERE key = 'security'")
    if idle and row["issued_at"] < now_utc() - timedelta(minutes=idle + settings.access_token_expire_minutes):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired after inactivity - please sign in again")
    user = await db.one("SELECT id, employee_id, email, role, is_active FROM users WHERE id = :u", u=int(data["sub"]))
    if not user or not user["is_active"]:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Account disabled")
    new = await issue_refresh_token(db, user["id"], str(row["family_id"]), ua, ip)
    return user, new


async def revoke_family(db: DB, token: str) -> None:
    row = await db.one("SELECT family_id FROM refresh_tokens WHERE token_hash = :h", h=sha256(token))
    if row:
        await db.exec("UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = :f AND revoked_at IS NULL", f=row["family_id"])


# ---------- TOTP ----------
def new_totp_secret() -> str:
    return pyotp.random_base32()


def totp_step(secret: str, code: str) -> int | None:
    """Time-step of the matching code (current +/- 1 step), else None. Callers persist it to block replay."""
    totp, code = pyotp.TOTP(secret), code.strip()
    if not code.isascii():   # hmac.compare_digest raises TypeError on non-ASCII str
        return None
    now = totp.timecode(time.time())
    for step in (now - 1, now, now + 1):
        if hmac.compare_digest(totp.generate_otp(step), code):
            return step
    return None


def new_recovery_codes(n: int = 8) -> list[str]:
    return [f"{secrets.token_hex(2)}-{secrets.token_hex(2)}".upper() for _ in range(n)]


# ---------- request principal + RBAC ----------
@dataclass(frozen=True)
class Principal:
    user_id: int
    employee_id: int
    role: str
    email: str

    @property
    def is_admin(self) -> bool:
        return self.role in ADMIN_ROLES


def account_gate(claims: dict) -> str | None:
    """Sessions that still owe a password change / MFA enrolment may only use /api/v1/auth/*."""
    if claims.get("must_change_password"):
        return "PASSWORD_CHANGE_REQUIRED: change your password to continue"
    if claims.get("mfa_setup_required"):
        return "MFA_SETUP_REQUIRED: set up two-step verification to continue"
    return None


def _principal(request: Request, gated: bool) -> Principal:
    auth = request.headers.get("authorization", "")
    if not auth.lower().startswith("bearer "):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    d = decode_token(auth[7:])
    p = Principal(int(d["sub"]), int(d["emp"]), d["role"], d["email"])
    if settings.portal == "admin" and not p.is_admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Admin portal requires SUPER_ADMIN or HR_MANAGER")
    if gated and (gate := account_gate(d)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, gate)
    return p


def current_principal(request: Request) -> Principal:
    """Every API route (directly, via require_roles or via get_db) - enforces the account gate."""
    return _principal(request, gated=True)


def auth_principal(request: Request) -> Principal:
    """Only for /api/v1/auth/* routes that a gated session must still reach (me, password, MFA enrolment)."""
    return _principal(request, gated=False)


WS_RECHECK_SECONDS = 60


class WsSession:
    """Auth of an open socket: token expiry is checked on every frame and on a timer, the users row
    (is_active, role) at least every WS_RECHECK_SECONDS and before every Copilot request."""

    def __init__(self, p: Principal, exp: float):
        self.p, self.exp, self.next_check = p, exp, 0.0

    def wait(self) -> float:
        """How long the receive loop may block before the next check is due."""
        return max(0.05, min(self.exp, self.next_check) - time.time())

    async def valid(self, recheck: bool = False) -> bool:
        now = time.time()
        if now >= self.exp:
            return False
        if recheck or now >= self.next_check:
            self.next_check = now + WS_RECHECK_SECONDS
            async with transaction(None, None, "SYSTEM") as db:
                u = await db.one("SELECT role, is_active FROM users WHERE id = :u", u=self.p.user_id)
            return bool(u and u["is_active"] and u["role"] == self.p.role)
        return True


def _ws_session(token: str) -> WsSession | None:
    try:
        d = decode_token(token)
    except HTTPException:
        return None
    p = Principal(int(d["sub"]), int(d["emp"]), d["role"], d["email"])
    if (settings.portal == "admin" and not p.is_admin) or account_gate(d):
        return None
    return WsSession(p, float(d["exp"]))


WS_AUTH_SECONDS = 10


async def ws_authenticate(ws: WebSocket) -> WsSession | None:
    """Accept, then require {"type": "auth", "token": <access JWT>} as the first frame within WS_AUTH_SECONDS.
    The token never rides in the URL, so it stays out of access logs, proxies and the browser console. CORS does not
    cover WebSockets, so a browser handshake from a page that is not one of our UIs is refused by its Origin.
    On failure the socket is closed with 4401 and None is returned."""
    await ws.accept()    # accept first: a close before accept reaches the browser as HTTP 403 / 1006, not 4401
    s = None
    origin = ws.headers.get("origin")
    if origin is None or origin in settings.origins:   # non-browser clients send no Origin; they still need a token
        try:
            m = await asyncio.wait_for(ws.receive_json(), WS_AUTH_SECONDS)
        except (TimeoutError, ValueError, KeyError, WebSocketDisconnect):   # silent, non-JSON, binary or gone
            m = None
        if isinstance(m, dict) and m.get("type") == "auth" and isinstance(m.get("token"), str):
            s = _ws_session(m["token"])
    if s and await s.valid(recheck=True):
        return s
    try:
        await ws.close(code=4401)
    except RuntimeError:   # the client already disconnected
        pass
    return None


def require_roles(*roles: str) -> Callable[..., Principal]:
    def guard(p: Principal = Depends(current_principal)) -> Principal:
        if p.role not in roles:
            raise HTTPException(status.HTTP_403_FORBIDDEN, f"Requires role: {', '.join(roles)}")
        return p

    return guard


async def _account_still_valid(db: DB, p: Principal) -> None:
    """An access token outlives a deactivation or role change by up to its 15 minutes; the users row (own row, readable
    under RLS) is the truth, so a disabled or re-roled account loses access on its very next request."""
    u = await db.one("SELECT role, is_active FROM users WHERE id = :u", u=p.user_id)
    if not u or not u["is_active"] or u["role"] != p.role:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session is no longer valid - please sign in again")


async def get_db(p: Principal = Depends(current_principal)) -> AsyncIterator[DB]:
    """Per-request transaction with RLS context (app.current_user_id / app.current_user_role)."""
    async with transaction(p.user_id, p.employee_id, p.role) as db:
        await _account_still_valid(db, p)
        yield db


async def auth_db(p: Principal = Depends(auth_principal)) -> AsyncIterator[DB]:
    """get_db for the ungated /api/v1/auth/* routes."""
    async with transaction(p.user_id, p.employee_id, p.role) as db:
        await _account_still_valid(db, p)
        yield db

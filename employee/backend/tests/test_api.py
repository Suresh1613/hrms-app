"""Integration tests against the seeded cgs_hrms database (run setup-db.ps1 first)."""
from sqlalchemy import text

from app.core.config import settings
from app.core.db import system_tx, transaction
from app.core.security import sha256

from .conftest import bearer, login


async def test_health(client):
    r = await client.get("/health")
    assert r.status_code == 200 and r.json()["database"] is True
    assert r.headers["x-frame-options"] == "DENY" and r.headers["x-content-type-options"] == "nosniff"


async def test_login_rejects_bad_password(client):
    r = await client.post("/api/v1/auth/login", json={"email": "employee@creativegeniussolutions.in", "password": "nope"})
    assert r.status_code == 401


async def test_login_me_and_profile_masking(client):
    tok = await login(client, "employee")
    assert tok["user"]["role"] == "EMPLOYEE"
    me = (await client.get("/api/v1/auth/me", headers=bearer(tok))).json()
    assert me["email"] == "employee@creativegeniussolutions.in"
    prof = (await client.get("/api/v1/profile", headers=bearer(tok))).json()
    assert "pan_enc" not in prof and prof["pan_masked"].startswith("XXXXXX")


async def test_refresh_rotation_and_reuse_detection(client):
    await login(client, "employee")
    old = client.cookies.get(settings.refresh_cookie)
    r1 = await client.post("/api/v1/auth/refresh")
    assert r1.status_code == 200 and r1.json()["access_token"]
    new = client.cookies.get(settings.refresh_cookie)
    assert new and new != old                                   # rotated
    client.cookies.set(settings.refresh_cookie, old)            # replay inside the grace window = lost race
    r409 = await client.post("/api/v1/auth/refresh")
    assert r409.status_code == 409
    async with system_tx() as db:                               # replay after the grace window = reuse
        await db.exec("UPDATE refresh_tokens SET used_at = now() - interval '1 minute' WHERE token_hash = :h",
                      h=sha256(old))
    client.cookies.set(settings.refresh_cookie, old)
    r2 = await client.post("/api/v1/auth/refresh")
    assert r2.status_code == 401 and "reuse" in r2.json()["detail"].lower()
    client.cookies.set(settings.refresh_cookie, new)            # whole family revoked
    assert (await client.post("/api/v1/auth/refresh")).status_code == 401
    client.cookies.clear()


async def test_rbac_employee_blocked_from_team(client):
    tok = await login(client, "employee")
    assert (await client.get("/api/v1/team/approvals", headers=bearer(tok))).status_code == 403
    lead = await login(client, "teamlead")
    assert (await client.get("/api/v1/team/approvals", headers=bearer(lead))).status_code == 200


async def test_rls_employee_sees_only_own_payslips(client):
    tok = await login(client, "employee")
    emp_id = tok["user"]["employee_id"]
    slips = (await client.get("/api/v1/payroll/my-payslips", headers=bearer(tok))).json()
    assert slips and all(s["employee_id"] == emp_id for s in slips)
    async with transaction(tok["user"]["user_id"], emp_id, "EMPLOYEE") as db:   # DB-level, bypassing API filters
        others = await db.val("SELECT count(*) FROM payslips WHERE employee_id <> :e", e=emp_id)
        att = await db.val("SELECT count(DISTINCT employee_id) FROM attendance_logs")
    assert others == 0 and att == 1


async def test_rls_team_lead_scope(client):
    lead = await login(client, "teamlead")
    u = lead["user"]
    async with transaction(u["user_id"], u["employee_id"], "TEAM_LEAD") as db:
        team = await db.val("SELECT count(DISTINCT employee_id) FROM attendance_logs")
        reports = await db.val("SELECT count(*) FROM employees WHERE manager_id = :m", m=u["employee_id"])
        foreign_slips = await db.val("SELECT count(*) FROM payslips WHERE employee_id <> :e", e=u["employee_id"])
    assert team >= reports + 1 > 1          # own + reporting subtree
    assert foreign_slips == 0               # payslips are never team-visible


async def test_rls_no_context_sees_nothing():
    from app.core.db import engine
    async with engine.connect() as c:
        assert (await c.execute(text("SELECT count(*) FROM payslips"))).scalar() == 0


async def test_copilot_fallback_creates_confirmation_then_executes(client):
    tok = await login(client, "employee")
    r = await client.post("/api/v1/ai/chat", headers=bearer(tok),
                          json={"message": "Please raise a ticket: VPN not working since morning", "history": []})
    assert r.status_code == 200
    actions = r.json()["actions"]
    assert actions and actions[0]["tool"] == "file_helpdesk_ticket"     # nothing written yet
    c = await client.post(f"/api/v1/ai/actions/{actions[0]['action_id']}/confirm", headers=bearer(tok))
    assert c.json()["status"] == "EXECUTED" and c.json()["result"]["ticket_no"].startswith("TKT-")

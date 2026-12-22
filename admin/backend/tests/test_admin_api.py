"""Admin API integration tests (requires seeded DB)."""
from sqlalchemy import text

from app.core.db import ro_engine

from .conftest import bearer, login


async def test_health_and_readonly_role(client):
    j = (await client.get("/health")).json()
    assert j["database"] and j["readonly_role"]


async def test_employee_and_team_lead_cannot_use_admin_portal(client):
    for who in ("employee", "teamlead"):
        r = await client.post("/api/v1/auth/login", json={"email": f"{who}@creativegeniussolutions.in", "password": "Cgs@Demo2026!"})
        assert r.status_code == 403


async def test_overview_has_1000_employees(client):
    tok = await login(client, "hrmanager")
    k = (await client.get("/api/v1/admin/overview", headers=bearer(tok))).json()["kpis"]
    assert k["headcount"] + k["onboarding"] == 1000


async def test_super_admin_only_endpoints(client):
    hr = await login(client, "hrmanager")
    assert (await client.get("/api/v1/admin/audit-logs", headers=bearer(hr))).status_code == 403
    assert (await client.put("/api/v1/admin/employees/5/role", json={"role": "EMPLOYEE"}, headers=bearer(hr))).status_code == 403
    sa = await login(client, "superadmin")
    assert (await client.get("/api/v1/admin/audit-logs", headers=bearer(sa))).status_code == 200


async def test_nl_sql_readonly_fallback_template(client):
    tok = await login(client, "hrmanager")
    r = await client.post("/api/v1/admin/ai/nl-sql", headers=bearer(tok), json={"question": "headcount by department"})
    assert r.status_code == 200
    body = r.json()
    assert sum(row["headcount"] for row in body["rows"]) >= 990 and body["chart"]


async def test_readonly_role_cannot_write_or_read_pii():
    async with ro_engine.connect() as c:
        for stmt in ("INSERT INTO audit_logs (action) VALUES ('x')", "SELECT pan_enc FROM employees LIMIT 1", "SELECT * FROM users LIMIT 1"):
            try:
                await c.execute(text(stmt))
                raise AssertionError(f"cgs_readonly executed: {stmt}")
            except Exception as e:
                assert "permission denied" in str(e).lower() or "read-only" in str(e).lower()
            await c.rollback()


async def test_payroll_batch_for_1000_and_anomaly_scan(client):
    tok = await login(client, "hrmanager")
    r = await client.post("/api/v1/admin/payroll/runs", headers=bearer(tok), json={"period_month": "2026-12-01"})
    assert r.status_code == 200, r.text
    assert r.json()["employees"] >= 980
    scan = await client.post(f"/api/v1/admin/payroll/runs/{r.json()['run_id']}/anomaly-scan", headers=bearer(tok))
    s = scan.json()["summary"]
    assert s["by_type"]["NET_PAY_SWING"] >= 1 and s["by_type"]["DUPLICATE_EXPENSE"] >= 1

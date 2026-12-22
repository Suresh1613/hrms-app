"""Regression tests: admin authz (role minting, SA protection, self-edits, reporting cycles), PDF auth/escaping,
letter-type routing, NL-to-SQL CTE shadowing + blocked-audit persistence, OKR cycle lifecycle, org settings, size params."""
import uuid
from datetime import date

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app.core import ai
from app.core.db import DB, engine, set_context, system_tx
from app.core.pdf import letter_pdf
from app.core.security import Principal
from app.core.sqlguard import validate
from app.routers import admin_ops

from .conftest import bearer, login

API = "/api/v1/admin"


async def emp_id(who: str) -> int:
    async with system_tx() as db:
        return await db.val("SELECT employee_id FROM users WHERE email = :e", e=f"{who}@creativegeniussolutions.in")


# ---------------- NL-to-SQL guard (#47) ----------------
@pytest.mark.parametrize("sql", [
    "SELECT * FROM pg_roles, (WITH pg_roles AS (SELECT 1) SELECT 1) s",
    "SELECT * FROM users, (WITH users AS (SELECT 1) SELECT 1) s",
    "WITH pg_roles AS (SELECT * FROM pg_roles) SELECT * FROM pg_roles",
    "SELECT * FROM (SELECT 1) AS pg_settings, LATERAL (SELECT * FROM pg_settings) z",
    "WITH a AS (SELECT * FROM pg_roles), pg_roles AS (SELECT 1) SELECT * FROM a",  # non-recursive CTE sees only earlier siblings
    "SELECT rolname FROM pg_roles UNION (WITH pg_roles AS (SELECT 'x' AS rolname) SELECT rolname FROM pg_roles)",
    "SELECT * FROM pg_roles WHERE EXISTS (WITH pg_roles AS (SELECT 1) SELECT 1 FROM pg_roles)",
    "SELECT 'unterminated FROM v_ro_employees",  # TokenError must be a 400, not a 500
])
def test_cte_shadowing_is_blocked(sql):
    with pytest.raises(HTTPException):
        validate(sql)


@pytest.mark.parametrize("sql", [
    "WITH X AS (SELECT department FROM v_ro_attrition) SELECT * FROM x",
    "WITH x AS (SELECT 1 AS a), y AS (SELECT * FROM x) SELECT * FROM y",
    "SELECT * FROM v_ro_employees e JOIN (WITH v AS (SELECT 1 AS a) SELECT * FROM v) q ON true",
    "WITH RECURSIVE r AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM r WHERE n < 5) SELECT * FROM r",
])
def test_scoped_ctes_still_allowed(sql):
    assert validate(sql).endswith("LIMIT 500")


# ---------------- PDF (#0) ----------------
def test_letter_pdf_escapes_markup(tmp_path):
    from PIL import Image
    png = tmp_path / "probe.png"
    Image.new("RGB", (2, 2)).save(png)
    pdf = letter_pdf("<b>T", "R & <i>", f'Hi **there**\n\n<img src="{png.as_posix()}" width="5" height="5"/>\n\n<b>unclosed')
    assert pdf.startswith(b"%PDF") and b"/Subtype /Image" not in pdf


async def test_document_pdf_requires_auth(client):
    body = {"title": "Offer Letter", "recipient": "Anyone", "markdown": "Dear X"}
    assert (await client.post(f"{API}/ai/documents/pdf", json=body)).status_code == 401
    r = await client.post(f"{API}/ai/documents/pdf", json=body, headers=bearer(await login(client, "hrmanager")))
    assert r.status_code == 200 and r.content.startswith(b"%PDF")


# ---------------- letters (#7) ----------------
async def test_letter_type_must_match_person(client):
    h = bearer(await login(client, "hrmanager"))
    for body in ({"letter_type": "OFFER", "emp_code": "CGS-0002"}, {"letter_type": "EXPERIENCE", "candidate_id": 1},
                 {"letter_type": "APPRAISAL", "candidate_id": 1}, {"letter_type": "APPOINTMENT", "candidate_id": 1}):
        r = await client.post(f"{API}/ai/documents", json=body, headers=h)
        assert r.status_code == 400, (body, r.text)
    r = await client.post(f"{API}/ai/documents", json={"letter_type": "EXPERIENCE", "emp_code": "CGS-0002"}, headers=h)
    assert r.status_code == 200 and r.json()["markdown"]


# ---------------- NL-SQL blocked audit persists (#25) ----------------
async def test_nl_sql_blocked_is_audited(client, monkeypatch):
    async def fake_json(*a, **k):
        return {"sql": "SELECT * FROM users", "explanation": "x"}
    monkeypatch.setattr(ai, "enabled", lambda: True)
    monkeypatch.setattr(ai, "generate_json", fake_json)
    marker = f"blocked audit probe {uuid.uuid4()}"
    r = await client.post(f"{API}/ai/nl-sql", json={"question": marker}, headers=bearer(await login(client, "hrmanager")))
    assert r.status_code == 400 and "allow-list" in r.json()["detail"]
    async with system_tx() as db:
        assert await db.val("SELECT count(*) FROM audit_logs WHERE action = 'NL_SQL_BLOCKED' AND details->>'question' = :q", q=marker) == 1


# ---------------- role minting / SA protection / self-edit / cycles (#1, #41, #27) ----------------
async def test_hr_cannot_mint_elevated_roles(client):
    h = bearer(await login(client, "hrmanager"))
    body = {"first_name": "Mint", "last_name": "Probe", "email": "mint.probe@example.com", "department_id": 1, "designation": "Engineer",
            "grade": "L2", "date_of_joining": "2027-01-04", "ctc_annual": 900000, "role": "HR_MANAGER"}
    for role in ("HR_MANAGER", "TEAM_LEAD"):
        r = await client.post(f"{API}/employees", json={**body, "role": role}, headers=h)
        assert r.status_code == 403, role


async def test_hr_cannot_touch_super_admin_or_self(client):
    h = bearer(await login(client, "hrmanager"))
    sa, hr = await emp_id("superadmin"), await emp_id("hrmanager")
    assert (await client.patch(f"{API}/employees/{sa}", json={"status": "EXITED"}, headers=h)).status_code == 403
    assert (await client.patch(f"{API}/employees/{sa}", json={"location": "Pune"}, headers=h)).status_code == 403
    assert (await client.patch(f"{API}/employees/{hr}", json={"ctc_annual": 9_000_000}, headers=h)).status_code == 403
    assert (await client.patch(f"{API}/employees/999999", json={"location": "Pune"}, headers=h)).status_code == 404


async def test_indirect_reporting_cycle_rejected(client):
    h = bearer(await login(client, "superadmin"))
    async with system_tx() as db:
        row = await db.one("SELECT g.id AS grand, e.id AS top FROM employees g JOIN employees m ON m.id = g.manager_id"
                           " JOIN employees e ON e.id = m.manager_id LIMIT 1")
    r = await client.patch(f"{API}/employees/{row['top']}", json={"manager_id": row["grand"]}, headers=h)
    assert r.status_code == 400 and "cycle" in r.json()["detail"]


# ---------------- OKR cycle lifecycle (#12) - run inside a rolled-back transaction ----------------
async def test_cycle_lifecycle_rolled_back():
    p = Principal(1, await emp_id("superadmin"), "SUPER_ADMIN", "superadmin@creativegeniussolutions.in")
    req = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 1)})
    async with engine.connect() as conn:
        tx = await conn.begin()
        try:
            await set_context(conn, p.user_id, p.employee_id, p.role)
            db = DB(conn)
            old = await db.val("SELECT id FROM okr_cycles WHERE status = 'ACTIVE'")
            new = await admin_ops.create_cycle(admin_ops.CycleIn(name="ZZ test cycle", start_date=date(2027, 1, 1), end_date=date(2027, 3, 31)), p, db)
            with pytest.raises(HTTPException) as e:
                await admin_ops.set_cycle_status(new["id"], admin_ops.CycleStatusIn(status="CLOSED"), req, p, db)
            assert e.value.status_code == 409 and "an ACTIVE cycle" in e.value.detail
            res = await admin_ops.set_cycle_status(new["id"], admin_ops.CycleStatusIn(status="ACTIVE"), req, p, db)
            assert res["cycle"]["status"] == "ACTIVE" and [c["id"] for c in res["closed"]] == ([old] if old else [])
            assert await db.val("SELECT count(*) FROM okr_cycles WHERE status = 'ACTIVE'") == 1
            res = await admin_ops.set_cycle_status(new["id"], admin_ops.CycleStatusIn(status="CLOSED"), req, p, db)
            assert res["cycle"]["status"] == "CLOSED"
            assert await db.val("SELECT count(*) FROM audit_logs WHERE action LIKE 'OKR_CYCLE_%' AND entity_id = :i", i=str(new["id"])) == 2
        finally:
            await tx.rollback()


async def test_cycle_status_http_guards(client):
    h = bearer(await login(client, "hrmanager"))
    assert (await client.patch(f"{API}/performance/cycles/999999", json={"status": "ACTIVE"}, headers=h)).status_code == 404
    assert (await client.patch(f"{API}/performance/cycles/1", json={"status": "PLANNED"}, headers=h)).status_code == 422


# ---------------- settings + leave policy (#45) ----------------
async def test_shift_and_statutory_settings(client):
    hr, sa = bearer(await login(client, "hrmanager")), bearer(await login(client, "superadmin"))
    cur = (await client.get(f"{API}/settings", headers=sa)).json()
    shift = cur.get("shift") or {"start": "10:00", "end": "19:00", "timezone": "Asia/Kolkata", "grace_minutes": 15}
    stat = cur.get("statutory") or {"pf_rate": 0.12, "pt_state": "Karnataka", "esi_threshold": 21000, "pf_wage_ceiling": 15000,
                                    "esi_employee_rate": 0.0075, "esi_employer_rate": 0.0325}
    assert (await client.put(f"{API}/settings/shift", json=shift, headers=hr)).status_code == 403
    assert (await client.put(f"{API}/settings/shift", json={**shift, "end": "09:00"}, headers=sa)).status_code == 422
    assert (await client.put(f"{API}/settings/statutory", json={**stat, "pf_rate": 2}, headers=sa)).status_code == 422
    assert (await client.put(f"{API}/settings/shift", json=shift, headers=sa)).json() == shift
    assert (await client.put(f"{API}/settings/statutory", json=stat, headers=sa)).json() == stat
    after = (await client.get(f"{API}/settings", headers=sa)).json()
    assert after["shift"] == shift and after["statutory"] == stat


async def test_leave_type_patch(client):
    h = bearer(await login(client, "hrmanager"))
    cl = next(t for t in (await client.get(f"{API}/leaves/types", headers=h)).json() if t["code"] == "CL")
    r = await client.patch(f"{API}/leaves/types/CL", json={"annual_quota": float(cl["annual_quota"])}, headers=h)
    assert r.status_code == 200 and float(r.json()["annual_quota"]) == float(cl["annual_quota"])
    assert (await client.patch(f"{API}/leaves/types/ZZ", json={"carry_forward": True}, headers=h)).status_code == 404
    assert (await client.patch(f"{API}/leaves/types/CL", json={"annual_quota": -1}, headers=h)).status_code == 422


# ---------------- size params (#50) ----------------
async def test_negative_page_size_is_422(client):
    h = bearer(await login(client, "hrmanager"))
    for url in (f"{API}/leaves?size=-5", f"{API}/assets?size=-5"):
        assert (await client.get(url, headers=h)).status_code == 422


async def test_create_employee_forces_password_change_rolled_back():
    from app.routers import admin_core
    p = Principal(1, await emp_id("superadmin"), "SUPER_ADMIN", "superadmin@creativegeniussolutions.in")
    req = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 1)})
    body = admin_core.EmployeeIn(first_name="Roll", last_name="Back", email=f"rb.{uuid.uuid4().hex[:8]}@example.com", department_id=1,
                                 designation="Engineer", grade="L2", date_of_joining=date(2027, 7, 1), ctc_annual=900000, role="TEAM_LEAD")
    async with engine.connect() as conn:
        tx = await conn.begin()
        try:
            await set_context(conn, p.user_id, p.employee_id, p.role)
            db = DB(conn)
            out = await admin_core.create_employee(body, req, p, db)
            u = await db.one("SELECT role, must_change_password FROM users WHERE employee_id = :e", e=out["id"])
            assert u == {"role": "TEAM_LEAD", "must_change_password": True}
            bal = {r["leave_type"]: float(r["entitled"]) for r in await db.all(
                "SELECT leave_type, entitled FROM leave_balances WHERE employee_id = :e", e=out["id"])}
            assert bal["CL"] == 6.0 and bal["EL"] == 9.0 and "PL" not in bal  # 6 of 12 months left
        finally:
            await tx.rollback()

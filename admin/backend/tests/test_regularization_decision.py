"""HR approval of a regularization that only requested a check-out time (seeded 'forgot to check out' rows):
must not 500 and must keep the recorded check-in. Runs in a rolled-back transaction."""
from datetime import datetime, time, timedelta

from fastapi import HTTPException

from app.core import agent, services
from app.core.common import IST, today_ist
from app.core.db import DB, engine, set_context, system_tx
from app.core.security import Principal

from .conftest import DOMAIN, bearer, login


async def test_approve_regularization_without_requested_check_in():
    async with system_tx() as db:
        hr = await db.one("SELECT id, employee_id, role, email FROM users WHERE email = :e", e=f"hrmanager@{DOMAIN}")
        emp = await db.val("SELECT employee_id FROM users WHERE email = :e", e=f"employee@{DOMAIN}")
    p = Principal(hr["id"], hr["employee_id"], hr["role"], hr["email"])
    d = today_ist() - timedelta(days=1)
    while d.weekday() >= 5:
        d -= timedelta(days=1)
    ci, co = datetime.combine(d, time(9, 50), IST), datetime.combine(d, time(22, 51), IST)
    async with engine.connect() as conn:
        tx = await conn.begin()
        try:
            db = DB(conn)
            await set_context(conn, p.user_id, p.employee_id, p.role)
            await db.exec("DELETE FROM attendance_logs WHERE employee_id = :e AND work_date = :d", e=emp, d=d)
            ins = ("INSERT INTO attendance_logs (employee_id, work_date, check_in, status, work_mode, source, regularization_status,"
                   " regularization_reason, requested_check_out) VALUES (:e, :d, :ci, 'PRESENT', 'OFFICE', 'WEB', 'PENDING', 'forgot', :co) RETURNING id")
            att = await db.val(ins, e=emp, d=d, ci=ci, co=co)
            assert (await services.decide_regularization(db, p, att, True))["regularization_status"] == "APPROVED"
            r = await db.one("SELECT check_in, check_out, status, worked_minutes, overtime_minutes FROM attendance_logs WHERE id = :i", i=att)
            assert r["check_in"] == ci and r["check_out"] == co and r["status"] == "PRESENT"
            assert r["worked_minutes"] == 781 and r["overtime_minutes"] == 231
            await db.exec("DELETE FROM attendance_logs WHERE id = :i", i=att)
            att = await db.val(ins, e=emp, d=d, ci=None, co=co)
            try:
                await services.decide_regularization(db, p, att, True)
                raise AssertionError("expected 400")
            except HTTPException as e:
                assert e.status_code == 400
        finally:
            await tx.rollback()


async def test_regularization_queue_lists(client):
    tok = await login(client, "hrmanager")
    r = await client.get("/api/v1/admin/attendance/regularizations", headers=bearer(tok))
    assert r.status_code == 200


def test_admin_copilot_parser_mirrored():
    from datetime import date
    assert agent.parse_dates("Apply leave on 2026-02-30", date(2026, 12, 16)) == []
    assert agent.leave_type_of("I will take casual leave tomorrow") == "CL"

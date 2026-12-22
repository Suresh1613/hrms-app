"""Verifier regressions (cluster D): weekday ranges, regularization phrasing, receipt race, future-year leave
decisions and credential/audit RLS. Every DB write is rolled back."""
import secrets
from contextlib import asynccontextmanager
from datetime import date, timedelta

import pytest
from sqlalchemy.exc import DBAPIError

from app.core import agent, services
from app.core.common import today_ist
from app.core.db import DB, engine, set_context, system_tx
from app.core.security import Principal
from app.routers.ai import NAV

from .conftest import DOMAIN

WED = date(2026, 12, 16)


def intent(msg: str, today: date = WED):
    return agent.fallback_intent(msg, agent.EMPLOYEE_TOOLS, NAV, today)


@pytest.mark.parametrize("msg,start,end", [
    ("Need leave on friday and monday", "2026-12-18", "2026-12-21"),
    ("Apply leave from friday to monday", "2026-12-18", "2026-12-21"),
    ("Apply leave from thursday to tuesday", "2026-12-17", "2026-12-22"),
    ("Apply leave on friday next week and monday", "2026-12-25", "2026-12-28"),
    ("Apply leave on Tues and Wed next week", "2026-12-22", "2026-12-23"),
    ("Apply leave this friday", "2026-12-18", "2026-12-18"),
    ("Need leave on wednesday", "2026-12-23", "2026-12-23"),          # said on a Wednesday: the next one
    ("Need leave on thurs", "2026-12-17", "2026-12-17"),
])
def test_weekday_ranges_follow_the_order_written(msg, start, end):
    _, a = intent(msg)
    assert (a["start_date"], a["end_date"]) == (start, end), (msg, a)


@pytest.mark.parametrize("msg,day,ci,co", [
    ("Regularize wednesday, forgot to check in 9:30 am to 6:30 pm", "2026-12-09", "09:30", "18:30"),   # never today
    ("I forgot to check out yesterday, left at 7:30 pm", "2026-12-15", "10:00", "19:30"),
    ("Regularize yesterday, left at 6:30", "2026-12-15", "10:00", "18:30"),
    ("forgot to check in yesterday, came at 9:40", "2026-12-15", "09:40", "19:00"),
    ("forgot to check in and check out yesterday, came at 9:40", "2026-12-15", "09:40", "19:00"),
    ("Regularize monday, forgot to check out at 8 pm", "2026-12-14", "10:00", "20:00"),
])
def test_regularization_single_time_and_weekday(msg, day, ci, co):
    name, a = intent(msg)
    assert name == "regularize_attendance" and (a["work_date"], a["check_in"], a["check_out"]) == (day, ci, co), a


async def _principal(local: str) -> Principal:
    async with system_tx() as db:
        u = await db.one("SELECT id, employee_id, role, email FROM users WHERE email = :e", e=f"{local}@{DOMAIN}")
    return Principal(u["id"], u["employee_id"], u["role"], u["email"])


@asynccontextmanager
async def _tx(p: Principal | None):
    async with engine.connect() as conn:
        tx = await conn.begin()
        try:
            await set_context(conn, p and p.user_id, p and p.employee_id, p.role if p else "SYSTEM")
            yield DB(conn)
        finally:
            await tx.rollback()


async def test_same_receipt_submissions_are_serialised():
    """Two employees submitting one receipt at the same time: the second waits for the first (it would then see its claim)."""
    emp, lead = await _principal("employee"), await _principal("teamlead")
    h = secrets.token_hex(32)
    claim = lambda p: {"category": "TRAVEL", "merchant": "Uber", "amount": 300, "invoice_date": today_ist().isoformat(),
                       "receipt_hash": h, "receipt_sig": services.receipt_sig(p.employee_id, h)}
    async with _tx(emp) as a, _tx(lead) as b:
        assert (await services.submit_expense(a, emp, claim(emp)))["status"]
        await b.exec("SET LOCAL lock_timeout = '300ms'")
        with pytest.raises(DBAPIError):   # blocked on the receipt's advisory lock until A commits / rolls back
            await services.submit_expense(b, lead, claim(lead))


async def test_future_year_leave_decision_creates_the_balance_row():
    emp, lead = await _principal("employee"), await _principal("teamlead")
    y = today_ist().year + 1
    async with _tx(None) as db:
        await db.exec("DELETE FROM leave_balances WHERE employee_id = :e AND year = :y", e=emp.employee_id, y=y)
        d = date(y, 1, 5)
        while d.weekday() >= 5:
            d += timedelta(days=1)
        lid = await db.val("INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, half_day, reason, status)"
                           " VALUES (:e, 'CL', :d, :d, 1, false, 'seeded january leave', 'PENDING_TL') RETURNING id", e=emp.employee_id, d=d)
        await set_context(db.conn, lead.user_id, lead.employee_id, lead.role)
        assert (await services.decide_leave(db, lead, lid, True, None, "TL"))["status"] == "APPROVED"
        row = await db.one("SELECT entitled, used, pending, cf_pending FROM leave_balances WHERE employee_id = :e AND year = :y"
                           " AND leave_type = 'CL'", e=emp.employee_id, y=y)
        assert row and float(row["used"]) == 1 and float(row["pending"]) == 0


async def test_employee_context_cannot_change_credentials_or_forge_audit():
    emp = await _principal("employee")
    async with _tx(emp) as db:
        assert await db.exec("UPDATE users SET role = 'SUPER_ADMIN' WHERE id = :u", u=emp.user_id) == 0
        assert await db.exec("UPDATE refresh_tokens SET revoked_at = NULL WHERE user_id = :u", u=emp.user_id) == 0
        assert await db.val("SELECT role FROM users WHERE id = :u", u=emp.user_id) == "EMPLOYEE"   # own row still readable
        await db.exec("INSERT INTO audit_logs (actor_user_id, portal, action) VALUES (:u, 'employee', 'SELF')", u=emp.user_id)
        with pytest.raises(DBAPIError):
            async with db.conn.begin_nested():
                await db.exec("INSERT INTO audit_logs (actor_user_id, portal, action) VALUES (1, 'employee', 'FORGED')")

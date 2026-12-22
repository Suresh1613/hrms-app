"""Payroll rules: LOP derivation, joiner/exit proration, exit month paid once (payroll vs FnF), claim linking, TDS cap.
DB tests run inside a transaction that is always rolled back (requires the seeded DB)."""
from contextlib import asynccontextmanager
from datetime import date, timedelta
from types import SimpleNamespace

from app.core import payroll as pe
from app.core.common import today_ist
from app.core.db import DB, engine, set_context
from app.core.security import Principal
from app.core.services import working_days
from app.routers import admin_payroll as ap

from .conftest import bearer, login

REQ = SimpleNamespace(client=None)


def _month_after(d: date, n: int) -> date:
    for _ in range(n):
        d = (d.replace(day=1) + timedelta(days=32)).replace(day=1)
    return d.replace(day=1)


@asynccontextmanager
async def sandbox():
    async with engine.connect() as conn:
        tx = await conn.begin()
        try:
            await set_context(conn, None, None, "SUPER_ADMIN")
            db = DB(conn)
            u = await db.one("SELECT id, employee_id, email FROM users WHERE role = 'SUPER_ADMIN' ORDER BY id LIMIT 1")
            yield db, Principal(u["id"], u["employee_id"], "SUPER_ADMIN", u["email"])
        finally:
            await tx.rollback()


def test_tds_follows_paid_salary_and_never_makes_net_negative():
    s = pe.build_structure(2_400_000)
    full_lop = pe.compute_payslip(s, 22, lop_days=22)
    assert full_lop.gross == 0 and full_lop.tds == 0 and full_lop.net_pay == 0
    half = pe.compute_payslip(s, 22, lop_days=11)
    assert half.tds == pe.rupees(pe.income_tax(s.gross * 12, "NEW").monthly_tds / 2) and half.net_pay > 0


async def test_register_rejects_non_positive_page_size(client):
    tok = await login(client, "hrmanager")
    r = await client.get("/api/v1/admin/payroll/runs/1/payslips?size=-1", headers=bearer(tok))
    assert r.status_code == 422


async def test_unpaid_days_derivation():
    async with sandbox() as (db, _):
        m0 = _month_after(today_ist(), 0)
        prev = (m0 - timedelta(days=1)).replace(day=1)
        emp = await db.val("SELECT id FROM employees WHERE status = 'ACTIVE' AND date_of_joining < :m ORDER BY id LIMIT 1 OFFSET 40", m=prev)
        free = [r["work_date"] for r in await db.all(
            "SELECT a.work_date FROM attendance_logs a WHERE a.employee_id = :e AND a.work_date BETWEEN :a AND :b AND a.status = 'PRESENT'"
            " AND NOT EXISTS (SELECT 1 FROM leave_requests l WHERE l.employee_id = a.employee_id AND l.status = 'APPROVED'"
            "                 AND a.work_date BETWEEN l.start_date AND l.end_date) ORDER BY a.work_date LIMIT 3", e=emp, a=prev, b=m0 - timedelta(days=1))]
        assert len(free) == 3
        before = (await ap._pay_days(db, prev, m0 - timedelta(days=1), [emp]))[emp]
        await db.exec("DELETE FROM attendance_logs WHERE employee_id = :e AND work_date IN (:a, :b)", e=emp, a=free[0], b=free[1])  # no-shows
        await db.exec("INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, reason, status)"
                      " VALUES (:e, 'CL', :d, :d, 1, 'test', 'APPROVED')", e=emp, d=free[1])                  # ...one covered by leave
        await db.exec("UPDATE attendance_logs SET status = 'HALF_DAY' WHERE employee_id = :e AND work_date = :d", e=emp, d=free[2])
        after = (await ap._pay_days(db, prev, m0 - timedelta(days=1), [emp]))[emp]
        assert after["eligible"] == before["eligible"]
        assert after["unpaid"] - before["unpaid"] == 1.5                       # 1 no-show + 0.5 half day, leave day paid
        # days from today on are not judged yet, even with no attendance at all
        fut = (await ap._pay_days(db, today_ist() + timedelta(days=1), today_ist() + timedelta(days=20), [emp])).get(emp)
        assert fut is None or fut["unpaid"] == 0


async def test_anomaly_scan_flags_no_show_days_like_payroll(monkeypatch):
    async def no_ai(*_a, **_k):
        return None
    monkeypatch.setattr(ap.ai, "generate", no_ai)  # fallback narrative, no network
    async with sandbox() as (db, _):
        m0 = today_ist().replace(day=1)
        prev = (m0 - timedelta(days=1)).replace(day=1)
        run = await db.one("SELECT id FROM payroll_runs WHERE period_month = :m", m=prev)
        emp = await db.one(
            "SELECT e.id, e.emp_code FROM payslips p JOIN employees e ON e.id = p.employee_id WHERE p.payroll_run_id = :r"
            " AND e.status = 'ACTIVE' AND e.date_of_joining < :m ORDER BY e.id LIMIT 1 OFFSET 77", r=run["id"], m=prev)
        free = [r["work_date"] for r in await db.all(
            "SELECT a.work_date FROM attendance_logs a WHERE a.employee_id = :e AND a.work_date BETWEEN :a AND :b AND a.status = 'PRESENT'"
            " AND NOT EXISTS (SELECT 1 FROM leave_requests l WHERE l.employee_id = a.employee_id AND l.status = 'APPROVED'"
            "                 AND a.work_date BETWEEN l.start_date AND l.end_date) ORDER BY a.work_date LIMIT 2",
            e=emp["id"], a=prev, b=m0 - timedelta(days=1))]
        assert len(free) == 2
        before = (await ap._pay_days(db, prev, m0 - timedelta(days=1), [emp["id"]]))[emp["id"]]["unpaid"]
        await db.exec("DELETE FROM attendance_logs WHERE employee_id = :e AND work_date IN (:a, :b)", e=emp["id"], a=free[0], b=free[1])
        scan = await ap.anomaly_scan(run["id"], db)
        hit = [f for f in scan["findings"] if f["type"] == "UNAPPROVED_ABSENCE" and f["emp_code"] == emp["emp_code"]]
        assert len(hit) == 1 and hit[0]["detail"].startswith(f"{float(before + 2):g} working day(s)")


async def test_proration_exit_month_fnf_and_claim_linking():
    async with sandbox() as (db, sa):
        m0 = _month_after(today_ist(), 2)                                     # future month: no attendance judged -> only proration
        prev = _month_after(today_ist(), 1)
        m1 = _month_after(m0, 1) - timedelta(days=1)
        for m in (prev, m0):
            await db.exec("UPDATE payroll_runs SET status = 'PROCESSED' WHERE period_month = :m", m=m)  # re-runnable
        a, b, c = [r["id"] for r in await db.all(
            "SELECT id FROM employees e WHERE status = 'ACTIVE' AND date_of_joining < :m AND NOT EXISTS"
            " (SELECT 1 FROM offboarding_cases o WHERE o.employee_id = e.id) ORDER BY id DESC LIMIT 3", m=prev)]
        doj, lwd_b, lwd_c = m0 + timedelta(days=9), m0 + timedelta(days=13), m0 + timedelta(days=16)
        await db.exec("UPDATE employees SET date_of_joining = :d WHERE id = :e", d=doj, e=a)                      # joiner mid-month
        case_b = await db.val("INSERT INTO offboarding_cases (employee_id, resignation_date, last_working_day, reason, status)"
                              " VALUES (:e, :r, :l, 'test', 'CLEARANCE') RETURNING id", e=b, r=today_ist(), l=lwd_b)
        case_c = await db.val("INSERT INTO offboarding_cases (employee_id, resignation_date, last_working_day, reason, status)"
                              " VALUES (:e, :r, :l, 'test', 'CLEARANCE') RETURNING id", e=c, r=today_ist(), l=lwd_c)
        await db.exec("UPDATE employees SET status = 'NOTICE' WHERE id IN (:b, :c)", b=b, c=c)
        f_c = await ap.fnf(case_c, ap.FnfIn(), db)                             # FnF before payroll -> FnF pays the exit month
        assert f_c["exit_month_paid_by"] == "FNF" and f_c["pending_salary"] > 0

        await ap.run_batch(ap.RunIn(period_month=prev), REQ, sa, db)
        claim1 = await db.val("INSERT INTO expense_claims (employee_id, category, merchant, invoice_date, amount, status)"
                              " VALUES (:e, 'INTERNET', 'ACT', :d, 999, 'APPROVED') RETURNING id", e=b, d=today_ist())
        await db.exec("UPDATE payslips SET net_pay = 0 WHERE employee_id = :e AND period_month = :m", e=b, m=prev)
        run = await ap.run_batch(ap.RunIn(period_month=m0), REQ, sa, db)
        slips = {r["employee_id"]: r for r in await db.all("SELECT * FROM payslips WHERE payroll_run_id = :r AND employee_id IN (:a, :b, :c)",
                                                            r=run["run_id"], a=a, b=b, c=c)}
        wd = run["working_days"]
        assert slips[a]["lop_days"] == await working_days(db, m0, doj - timedelta(days=1))                      # not employed yet
        assert slips[b]["paid_days"] == await working_days(db, m0, lwd_b)                                        # paid to LWD only
        assert slips[b]["paid_days"] < wd
        assert c not in slips                                                                                    # FnF settled it
        assert claim1 in slips[b]["breakdown"]["reimbursement_claim_ids"] and slips[b]["reimbursements"] >= 999

        f_b = await ap.fnf(case_b, ap.FnfIn(), db)                             # payroll first -> FnF pays no exit-month days
        assert f_b["exit_month_paid_by"] == "PAYROLL" and f_b["pending_salary"] == 0

        scan = await ap.anomaly_scan(run["run_id"], db)                         # previous net pay 0 must not crash the scan
        assert "NET_PAY_SWING" in scan["summary"]["by_type"]

        late = await db.val("INSERT INTO expense_claims (employee_id, category, merchant, invoice_date, amount, status)"
                            " VALUES (:e, 'INTERNET', 'ACT', :d, 555, 'APPROVED') RETURNING id", e=b, d=today_ist())  # approved after processing
        await ap.lock(run["run_id"], REQ, sa, db)
        st = {r["id"]: r for r in await db.all("SELECT id, status, payroll_run_id FROM expense_claims WHERE id IN (:x, :y)", x=claim1, y=late)}
        assert st[claim1]["status"] == "REIMBURSED" and st[claim1]["payroll_run_id"] == run["run_id"]
        assert st[late]["status"] == "APPROVED" and st[late]["payroll_run_id"] is None                         # never paid -> not REIMBURSED

        await ap.unlock(run["run_id"], REQ, sa, db)                            # unlock + re-run keeps the paid claim and adds the new one
        await ap.run_batch(ap.RunIn(period_month=m0), REQ, sa, db)
        ids = await db.val("SELECT breakdown->'reimbursement_claim_ids' FROM payslips WHERE payroll_run_id = :r AND employee_id = :e",
                           r=run["run_id"], e=b)
        assert claim1 in ids and late in ids

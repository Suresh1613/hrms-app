"""/api/v1/admin/payroll/* (batch run, anomaly scan, lock/unlock/publish, register, PDFs, structure builder)
and /api/v1/admin/lifecycle/* (onboarding, offboarding, exit interview, clearance, FnF)."""
import json
from datetime import date, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from ..core import ai
from ..core import payroll as pe
from ..core.audit import audit
from ..core.common import client_ip, today_ist
from ..core.crypto import mask
from ..core.db import DB
from ..core.events import notify, publish
from ..core.pdf import payslip_pdf
from ..core.security import Principal, current_principal, get_db, require_roles
from ..core.services import working_days

router = APIRouter(prefix="/api/v1/admin", tags=["admin-payroll", "admin-lifecycle"])
super_admin = require_roles("SUPER_ADMIN")


class RunIn(BaseModel):
    period_month: date


class StructureIn(BaseModel):
    ctc_annual: float = Field(gt=300000, le=50_000_000)
    regime: str = Field(default="NEW", pattern="^(OLD|NEW)$")
    sec_80c: float = 0
    sec_80d: float = 0
    rent_paid_annual: float = 0


class TaskPatch(BaseModel):
    status: str = Field(pattern="^(PENDING|IN_PROGRESS|DONE|VERIFIED)$")
    notes: str | None = Field(default=None, max_length=500)


class ExitIn(BaseModel):
    employee_id: int
    resignation_date: date
    last_working_day: date
    reason: str = Field(min_length=3, max_length=300)


class CasePatch(BaseModel):
    status: str | None = Field(default=None, pattern="^(REQUESTED|APPROVED|CLEARANCE|FNF_PENDING|CLOSED)$")
    clearance: dict[str, bool] | None = None
    exit_interview: dict | None = None


class FnfIn(BaseModel):
    notice_shortfall_days: int = Field(default=0, ge=0, le=90)
    asset_recovery: float = Field(default=0, ge=0)


def _month(d: date) -> tuple[date, date]:
    m0 = d.replace(day=1)
    return m0, (m0 + timedelta(days=32)).replace(day=1) - timedelta(days=1)


# One LOP rule for payroll and the anomaly scan. Per employee, every working day (Mon-Fri, not a NATIONAL holiday) inside
# the employment window [max(month start, DOJ), min(month end, date_of_exit or open offboarding LWD)] is paid when it has a
# PRESENT/HOLIDAY or approved-regularization attendance row (HALF_DAY = 0.5) and/or APPROVED leave (half-day leave = 0.5).
# Days from today on are not judged yet (month in progress) unless an explicit ABSENT row exists.
# eligible = working days in the window (proration), unpaid = LOP days inside it.
PAY_DAYS_SQL = """
WITH emp AS (
  SELECT e.id, greatest(e.date_of_joining, CAST(:a AS date)) AS d0,
         least(CAST(:b AS date), coalesce(e.date_of_exit, oc.last_working_day, CAST(:b AS date))) AS d1
  FROM employees e
  LEFT JOIN LATERAL (SELECT c.last_working_day FROM offboarding_cases c WHERE c.employee_id = e.id AND c.status <> 'CLOSED'
                     ORDER BY c.id DESC LIMIT 1) oc ON true
  WHERE e.id = ANY(CAST(:ids AS bigint[]))
), d AS (
  SELECT emp.id AS employee_id, CAST(g AS date) AS day
  FROM emp CROSS JOIN LATERAL generate_series(CAST(emp.d0 AS timestamp), CAST(emp.d1 AS timestamp), interval '1 day') g
  WHERE extract(isodow FROM g) < 6
    AND NOT EXISTS (SELECT 1 FROM holidays h WHERE h.type = 'NATIONAL' AND h.holiday_date = CAST(g AS date))
)
SELECT d.employee_id, count(*) AS eligible,
       coalesce(sum(greatest(0, 1 - CASE WHEN a.regularization_status = 'APPROVED' OR a.status IN ('PRESENT','HOLIDAY') THEN 1
                                         WHEN a.status = 'HALF_DAY' THEN 0.5 ELSE 0 END - coalesce(lv.credit, 0)))
                FILTER (WHERE d.day < CAST(:today AS date) OR a.status = 'ABSENT'), 0) AS unpaid
FROM d
LEFT JOIN attendance_logs a ON a.employee_id = d.employee_id AND a.work_date = d.day
LEFT JOIN LATERAL (SELECT max(CASE WHEN l.half_day THEN 0.5 ELSE 1 END) AS credit FROM leave_requests l
                   WHERE l.employee_id = d.employee_id AND l.status = 'APPROVED' AND d.day BETWEEN l.start_date AND l.end_date) lv ON true
GROUP BY d.employee_id
"""


async def _pay_days(db: DB, m0: date, m1: date, ids: list[int]) -> dict[int, dict]:
    rows = await db.all(PAY_DAYS_SQL, a=m0, b=m1, today=today_ist(), ids=ids)
    return {r["employee_id"]: {"eligible": int(r["eligible"]), "unpaid": Decimal(r["unpaid"])} for r in rows}


async def _structure(db: DB, emp_id: int) -> pe.SalaryStructure | None:
    s = await db.one("SELECT * FROM salary_structures WHERE employee_id = :e AND is_current ORDER BY effective_from DESC LIMIT 1", e=emp_id)
    if not s:
        return None
    return pe.SalaryStructure(s["ctc_annual"], s["basic_monthly"], s["hra_monthly"], s["special_monthly"],
                              s["performance_bonus_annual"] / 12, s["employer_pf_monthly"], s["gratuity_monthly"])


# ---------------- payroll ----------------
@router.get("/payroll/runs")
async def runs(db: DB = Depends(get_db)):
    return await db.all("SELECT r.*, u.email AS locked_by_email FROM payroll_runs r LEFT JOIN users u ON u.id = r.locked_by ORDER BY period_month DESC")


@router.post("/payroll/runs")
async def run_batch(body: RunIn, request: Request, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    """Processes payroll for every eligible employee (1,000) in one transaction."""
    m0, m1 = _month(body.period_month)
    run = await db.one("SELECT * FROM payroll_runs WHERE period_month = :m FOR UPDATE", m=m0)
    if run and run["status"] in ("LOCKED", "PUBLISHED"):
        raise HTTPException(409, f"Payroll for {m0:%b %Y} is {run['status']} - unlock first (Super Admin)")
    if not run:
        run = await db.one("INSERT INTO payroll_runs (period_month) VALUES (:m) RETURNING *", m=m0)
    await db.exec("DELETE FROM payslips WHERE payroll_run_id = :r", r=run["id"])
    # Re-run (or unlock + re-run): claims this run paid before go back to the pool and are re-assigned below.
    await db.exec("UPDATE expense_claims SET status = 'APPROVED', payroll_run_id = NULL WHERE payroll_run_id = :r"
                  " AND status IN ('APPROVED','REIMBURSED')", r=run["id"])
    wd = await working_days(db, m0, m1)
    # Exit month: paid here (prorated to the LWD) unless FnF already settled it (fnf.pending_salary > 0) - never both.
    emps = await db.all("SELECT e.id, e.tax_regime, s.ctc_annual, s.basic_monthly, s.hra_monthly, s.special_monthly, s.performance_bonus_annual,"
                        " s.employer_pf_monthly, s.gratuity_monthly, t.sec_80c, t.sec_80d, t.rent_paid_annual, t.home_loan_interest, t.nps_80ccd1b"
                        " FROM employees e JOIN salary_structures s ON s.employee_id = e.id AND s.is_current"
                        " LEFT JOIN tax_declarations t ON t.employee_id = e.id AND t.fiscal_year = :fy"
                        " WHERE (e.status IN ('ACTIVE','NOTICE','EXITED') OR (e.status = 'ONBOARDING' AND e.date_of_joining <= :today))"
                        " AND e.date_of_joining <= :m1 AND (e.date_of_exit >= :m0 OR (e.date_of_exit IS NULL AND e.status <> 'EXITED'))"
                        " AND NOT EXISTS (SELECT 1 FROM offboarding_cases c WHERE c.employee_id = e.id AND c.last_working_day BETWEEN :m0 AND :m1"
                        "                 AND coalesce(CAST(c.fnf->>'pending_salary' AS numeric), 0) > 0)",
                        m0=m0, m1=m1, today=today_ist(),
                        fy=f"{m0.year if m0.month >= 4 else m0.year - 1}-{str((m0.year if m0.month >= 4 else m0.year - 1) + 1)[-2:]}")
    days = await _pay_days(db, m0, m1, [e["id"] for e in emps])
    emps = [e for e in emps if e["id"] in days]  # no working day inside the employment window -> no payslip
    # Claim the approved, unpaid expense claims of exactly these employees and remember which claim went into which payslip.
    claims: dict[int, list] = {}
    for c in await db.all("UPDATE expense_claims SET payroll_run_id = :r WHERE status = 'APPROVED' AND payroll_run_id IS NULL"
                          " AND employee_id = ANY(CAST(:ids AS bigint[])) RETURNING id, employee_id, amount",
                          r=run["id"], ids=[e["id"] for e in emps]):
        claims.setdefault(c["employee_id"], []).append(c)
    rows, tg, tn, td = [], Decimal(0), Decimal(0), Decimal(0)
    for e in emps:
        s = pe.SalaryStructure(e["ctc_annual"], e["basic_monthly"], e["hra_monthly"], e["special_monthly"], e["performance_bonus_annual"] / 12,
                               e["employer_pf_monthly"], e["gratuity_monthly"])
        decl = pe.Declarations(e["sec_80c"] or 0, e["sec_80d"] or 0, e["rent_paid_annual"] or 0, e["home_loan_interest"] or 0, e["nps_80ccd1b"] or 0)
        d, mine = days[e["id"]], claims.get(e["id"], [])
        lop = min(Decimal(wd), wd - d["eligible"] + d["unpaid"])  # days outside the employment window + unpaid days inside it
        ps = pe.compute_payslip(s, wd, lop, sum((c["amount"] for c in mine), Decimal(0)), e["tax_regime"], decl)
        breakdown = {"eligible_days": d["eligible"], "not_employed_days": wd - d["eligible"], "unpaid_days": float(d["unpaid"]),
                     "reimbursement_claim_ids": sorted(c["id"] for c in mine)}
        rows.append({"r": run["id"], "e": e["id"], "m": m0, "breakdown": json.dumps(breakdown), **ps.__dict__})
        tg, tn, td = tg + ps.gross, tn + ps.net_pay, td + ps.total_deductions
    if rows:
        await db.conn.execute(text(
            "INSERT INTO payslips (payroll_run_id, employee_id, period_month, working_days, paid_days, lop_days, basic, hra, special_allowance,"
            " performance_bonus, reimbursements, gross, epf_employee, epf_employer, esi_employee, esi_employer, professional_tax, tds,"
            " total_deductions, net_pay, gratuity_accrual, tax_regime, breakdown) VALUES (:r, :e, :m, :working_days, :paid_days, :lop_days, :basic,"
            " :hra, :special_allowance, :performance_bonus, :reimbursements, :gross, :epf_employee, :epf_employer, :esi_employee, :esi_employer,"
            " :professional_tax, :tds, :total_deductions, :net_pay, :gratuity_accrual, :tax_regime, CAST(:breakdown AS jsonb))"), rows)
    await db.exec("UPDATE payroll_runs SET status = 'PROCESSED', processed_at = now(), employee_count = :n, total_gross = :g, total_net = :t,"
                  " total_deductions = :d, anomaly_report = NULL WHERE id = :i", n=len(rows), g=tg, t=tn, d=td, i=run["id"])
    await audit(db, p, "PAYROLL_PROCESSED", "payroll_runs", run["id"], {"period": m0.isoformat(), "employees": len(rows)}, client_ip(request))
    return {"run_id": run["id"], "period_month": m0, "employees": len(rows), "working_days": wd, "total_gross": tg, "total_net": tn}


@router.post("/payroll/runs/{run_id}/anomaly-scan")
async def anomaly_scan(run_id: int, db: DB = Depends(get_db)):
    """Pre-finalization scan: net swings >15%, duplicate claims, unapproved absences, PF/ESI/TDS mismatches."""
    run = await db.one("SELECT * FROM payroll_runs WHERE id = :i", i=run_id)
    if not run:
        raise HTTPException(404, "Run not found")
    m0, m1 = _month(run["period_month"])
    prev = (m0 - timedelta(days=1)).replace(day=1)
    findings = []
    swings = await db.all(
        "SELECT e.emp_code, e.full_name, c.net_pay AS current, p.net_pay AS previous, round(100 * (c.net_pay - p.net_pay) / nullif(p.net_pay, 0), 1) AS pct"
        " FROM payslips c JOIN payslips p ON p.employee_id = c.employee_id AND p.period_month = :pm JOIN employees e ON e.id = c.employee_id"
        " WHERE c.payroll_run_id = :r AND p.net_pay > 0 AND abs(c.net_pay - p.net_pay) > 0.15 * p.net_pay"
        " ORDER BY abs(c.net_pay - p.net_pay) DESC LIMIT 50",
        r=run_id, pm=prev)
    findings += [{"type": "NET_PAY_SWING", "severity": "HIGH" if abs(float(s["pct"])) > 30 else "MEDIUM", "emp_code": s["emp_code"],
                  "employee": s["full_name"], "detail": f"Net pay changed {float(s['pct']):+.1f}% (₹{float(s['previous']):,.0f} → ₹{float(s['current']):,.0f})"}
                 for s in swings]
    dups = await db.all("SELECT x.receipt_hash, count(*) AS n, sum(x.amount) AS total, string_agg(DISTINCT e.emp_code, ', ') AS emp_codes"
                        " FROM expense_claims x JOIN employees e ON e.id = x.employee_id WHERE x.receipt_hash IS NOT NULL AND x.status <> 'REJECTED'"
                        " GROUP BY x.receipt_hash HAVING count(*) > 1")
    findings += [{"type": "DUPLICATE_EXPENSE", "severity": "HIGH", "emp_code": d["emp_codes"], "employee": None,
                  "detail": f"Same receipt submitted {d['n']} times (₹{float(d['total']):,.0f})"} for d in dups]
    staff = await db.all("SELECT e.id, e.emp_code, e.full_name FROM payslips p JOIN employees e ON e.id = p.employee_id WHERE p.payroll_run_id = :r",
                         r=run_id)
    days = await _pay_days(db, m0, m1, [s["id"] for s in staff])
    absent = sorted((s | {"days": days[s["id"]]["unpaid"]} for s in staff if s["id"] in days and days[s["id"]]["unpaid"] > 0),
                    key=lambda a: -a["days"])
    findings += [{"type": "UNAPPROVED_ABSENCE", "severity": "MEDIUM", "emp_code": a["emp_code"], "employee": a["full_name"],
                  "detail": f"{float(a['days']):g} working day(s) with no attendance, approved regularization or approved leave - LOP"}
                 for a in absent]
    mism = await db.all(
        "SELECT e.emp_code, e.full_name, p.epf_employee, p.basic, p.esi_employee, p.gross, p.reimbursements, p.tds, p.net_pay FROM payslips p"
        " JOIN employees e ON e.id = p.employee_id WHERE p.payroll_run_id = :r AND ("
        " abs(p.epf_employee - round(least(p.basic, 15000) * 0.12)) > 1"
        " OR ((p.gross - p.reimbursements) <= 21000 AND p.esi_employee = 0) OR ((p.gross - p.reimbursements) > 21000 AND p.esi_employee > 0)"
        " OR p.tds < 0 OR p.net_pay <= 0)", r=run_id)
    findings += [{"type": "STATUTORY_MISMATCH", "severity": "HIGH", "emp_code": m["emp_code"], "employee": m["full_name"],
                  "detail": f"PF/ESI/TDS check failed (EPF ₹{float(m['epf_employee']):,.0f}, ESI ₹{float(m['esi_employee']):,.0f}, TDS ₹{float(m['tds']):,.0f})"}
                 for m in mism]
    summary = {"total": len(findings), "high": sum(f["severity"] == "HIGH" for f in findings),
               "by_type": {t: sum(f["type"] == t for f in findings) for t in ("NET_PAY_SWING", "DUPLICATE_EXPENSE", "UNAPPROVED_ABSENCE", "STATUTORY_MISMATCH")}}
    narrative = await ai.generate(f"Summarize these payroll anomalies for the HR/Finance team in 4 bullets with recommended actions: {summary}; "
                                  f"samples: {findings[:12]}", system="You are an Indian payroll controller.", pro=True)
    report = {"scanned_at": today_ist().isoformat(), "employees_scanned": run["employee_count"], "summary": summary, "findings": findings,
              "narrative": narrative or (f"{summary['total']} findings ({summary['high']} high). Review net-pay swings (salary revisions or LOP), "
                                         "reject duplicate receipts before reimbursement sync, and confirm unapproved absences with Team Leads before locking."),
              "ai_mode": "gemini" if narrative else "fallback"}
    await db.exec("UPDATE payroll_runs SET anomaly_report = CAST(:a AS jsonb) WHERE id = :i", a=json.dumps(report, default=str), i=run_id)
    return report


@router.post("/payroll/runs/{run_id}/lock")
async def lock(run_id: int, request: Request, p: Principal = Depends(super_admin), db: DB = Depends(get_db)):
    run = await db.one("SELECT * FROM payroll_runs WHERE id = :i FOR UPDATE", i=run_id)
    if not run or run["status"] != "PROCESSED":
        raise HTTPException(409, "Only PROCESSED runs can be locked")
    if not run["anomaly_report"]:
        raise HTTPException(409, "Run the AI anomaly scan before locking")
    await db.exec("UPDATE payroll_runs SET status = 'LOCKED', locked_at = now(), locked_by = :u WHERE id = :i", u=p.user_id, i=run_id)
    # Only the claims run_batch put into this run's payslips (see payslips.breakdown.reimbursement_claim_ids).
    await db.exec("UPDATE expense_claims SET status = 'REIMBURSED' WHERE payroll_run_id = :i AND status = 'APPROVED'", i=run_id)
    await audit(db, p, "PAYROLL_LOCKED", "payroll_runs", run_id, {"period": str(run["period_month"])}, client_ip(request))
    return {"run_id": run_id, "status": "LOCKED"}


@router.post("/payroll/runs/{run_id}/unlock")
async def unlock(run_id: int, request: Request, p: Principal = Depends(super_admin), db: DB = Depends(get_db)):
    run = await db.one("SELECT * FROM payroll_runs WHERE id = :i FOR UPDATE", i=run_id)
    if not run or run["status"] not in ("LOCKED", "PUBLISHED"):
        raise HTTPException(409, "Run is not locked")
    await db.exec("UPDATE payroll_runs SET status = 'PROCESSED', locked_at = NULL, locked_by = NULL WHERE id = :i", i=run_id)
    await audit(db, p, "PAYROLL_UNLOCKED", "payroll_runs", run_id, {"period": str(run["period_month"])}, client_ip(request))
    return {"run_id": run_id, "status": "PROCESSED"}


@router.post("/payroll/runs/{run_id}/publish")
async def publish_run(run_id: int, request: Request, p: Principal = Depends(super_admin), db: DB = Depends(get_db)):
    run = await db.one("SELECT * FROM payroll_runs WHERE id = :i FOR UPDATE", i=run_id)
    if not run or run["status"] != "LOCKED":
        raise HTTPException(409, "Lock the run before publishing")
    await db.exec("UPDATE payroll_runs SET status = 'PUBLISHED' WHERE id = :i", i=run_id)
    n = await db.exec("INSERT INTO notifications (employee_id, title, body, kind, link) SELECT employee_id, 'Payslip published',"
                      " 'Your payslip for ' || to_char(period_month, 'Mon YYYY') || ' is ready.', 'PAYROLL', '/payroll' FROM payslips WHERE payroll_run_id = :i", i=run_id)
    await publish(db, "all", "notification", {"title": "Payslip published", "body": f"Payslips for {run['period_month']:%b %Y} are live.", "link": "/payroll"})
    await audit(db, p, "PAYROLL_PUBLISHED", "payroll_runs", run_id, {"notified": n}, client_ip(request))
    return {"run_id": run_id, "status": "PUBLISHED", "notified": n}


@router.get("/payroll/runs/{run_id}/payslips")
async def register(run_id: int, q: str = "", page: int = Query(1, ge=1), size: int = Query(50, ge=1, le=200), db: DB = Depends(get_db)):
    w = "WHERE p.payroll_run_id = :r AND (:q = '' OR e.full_name ILIKE '%' || :q || '%' OR e.emp_code ILIKE '%' || :q || '%')"
    base = " FROM payslips p JOIN employees e ON e.id = p.employee_id JOIN departments d ON d.id = e.department_id "
    total = await db.val("SELECT count(*)" + base + w, r=run_id, q=q)
    rows = await db.all("SELECT p.*, e.emp_code, e.full_name, d.name AS department" + base + w + " ORDER BY e.emp_code LIMIT :l OFFSET :o",
                        r=run_id, q=q, l=size, o=(page - 1) * size)
    by_dept = await db.all("SELECT department, total_gross, total_net, total_pf, total_esi, total_pt, total_tds, headcount FROM v_payroll_aggregates"
                           " WHERE period_month = (SELECT period_month FROM payroll_runs WHERE id = :r) ORDER BY total_gross DESC", r=run_id)
    return {"items": rows, "total": total, "by_department": by_dept}


@router.get("/payroll/payslips/{slip_id}/pdf")
async def slip_pdf(slip_id: int, db: DB = Depends(get_db)):
    s = await db.one("SELECT * FROM payslips WHERE id = :i", i=slip_id)
    if not s:
        raise HTTPException(404, "Payslip not found")
    e = await db.one("SELECT e.full_name, e.emp_code, e.designation, e.uan, e.pan_last4, e.bank_last4, d.name AS department FROM employees e"
                     " JOIN departments d ON d.id = e.department_id WHERE e.id = :e", e=s["employee_id"])
    e["pan_masked"], e["bank_masked"] = mask(e["pan_last4"]), mask(e["bank_last4"], 12)
    return Response(payslip_pdf(e, s), media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="Payslip_{e["emp_code"]}_{s["period_month"]:%Y-%m}.pdf"'})


@router.post("/payroll/structure-preview")
async def structure_preview(body: StructureIn, _: Principal = Depends(current_principal)):
    s = pe.build_structure(body.ctc_annual)
    decl = pe.Declarations(body.sec_80c, body.sec_80d, body.rent_paid_annual)
    slip = pe.compute_payslip(s, 22, 0, 0, body.regime, decl)
    return {"structure": s.as_dict(), "sample_payslip": slip.as_dict(), "regimes": pe.compare_regimes(s, decl)}


# ---------------- lifecycle ----------------
@router.get("/lifecycle/onboarding")
async def onboarding(db: DB = Depends(get_db)):
    return await db.all(
        "SELECT e.id, e.emp_code, e.full_name, e.designation, e.date_of_joining, e.status, d.name AS department,"
        " count(t.id) AS tasks, count(t.id) FILTER (WHERE t.status IN ('DONE','VERIFIED')) AS done,"
        " json_agg(json_build_object('id', t.id, 'title', t.title, 'category', t.category, 'owner_team', t.owner_team, 'status', t.status,"
        " 'due_date', t.due_date) ORDER BY t.due_date) AS checklist"
        " FROM employees e JOIN departments d ON d.id = e.department_id JOIN onboarding_tasks t ON t.employee_id = e.id"
        " WHERE e.status = 'ONBOARDING' OR e.date_of_joining >= current_date - 45 GROUP BY e.id, d.name ORDER BY e.date_of_joining DESC")


@router.patch("/lifecycle/onboarding/tasks/{task_id}")
async def update_task(task_id: int, body: TaskPatch, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    t = await db.one("UPDATE onboarding_tasks SET status = :s, notes = coalesce(:n, notes), completed_at = CASE WHEN :s IN ('DONE','VERIFIED')"
                     " THEN now() END WHERE id = :i RETURNING *", s=body.status, n=body.notes, i=task_id)
    if not t:
        raise HTTPException(404, "Task not found")
    if t["category"] == "IT_ASSET" and body.status == "IN_PROGRESS":  # IT asset allocation trigger
        asset = await db.one("SELECT id FROM it_assets WHERE asset_type = 'LAPTOP' AND status = 'AVAILABLE' ORDER BY purchase_date DESC LIMIT 1 FOR UPDATE")
        if asset and not await db.val("SELECT count(*) FROM asset_assignments s JOIN it_assets a ON a.id = s.asset_id WHERE s.employee_id = :e"
                                      " AND a.asset_type = 'LAPTOP' AND s.returned_at IS NULL", e=t["employee_id"]):
            await db.exec("INSERT INTO asset_assignments (asset_id, employee_id) VALUES (:a, :e)", a=asset["id"], e=t["employee_id"])
            await db.exec("UPDATE it_assets SET status = 'ASSIGNED' WHERE id = :a", a=asset["id"])
            t["asset_allocated"] = asset["id"]
    left = await db.val("SELECT count(*) FROM onboarding_tasks WHERE employee_id = :e AND status NOT IN ('DONE','VERIFIED')", e=t["employee_id"])
    if left == 0:
        await db.exec("UPDATE employees SET status = 'ACTIVE' WHERE id = :e AND status = 'ONBOARDING' AND date_of_joining <= current_date", e=t["employee_id"])
    return t


@router.get("/lifecycle/offboarding")
async def offboarding(db: DB = Depends(get_db)):
    return await db.all("SELECT c.*, e.emp_code, e.full_name, e.designation, d.name AS department, e.date_of_joining FROM offboarding_cases c"
                        " JOIN employees e ON e.id = c.employee_id JOIN departments d ON d.id = e.department_id ORDER BY c.last_working_day")


@router.post("/lifecycle/offboarding")
async def create_exit(body: ExitIn, request: Request, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    if body.last_working_day < body.resignation_date:
        raise HTTPException(400, "Last working day must be after resignation")
    row = await db.one("INSERT INTO offboarding_cases (employee_id, resignation_date, last_working_day, reason) VALUES (:e, :r, :l, :re) RETURNING *",
                       e=body.employee_id, r=body.resignation_date, l=body.last_working_day, re=body.reason)
    await db.exec("UPDATE employees SET status = 'NOTICE' WHERE id = :e", e=body.employee_id)
    await audit(db, p, "EXIT_INITIATED", "offboarding_cases", row["id"], ip=client_ip(request))
    return row


@router.patch("/lifecycle/offboarding/{case_id}")
async def update_case(case_id: int, body: CasePatch, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    c = await db.one("SELECT * FROM offboarding_cases WHERE id = :i FOR UPDATE", i=case_id)
    if not c:
        raise HTTPException(404, "Case not found")
    clearance = {**c["clearance"], **(body.clearance or {})}
    status = body.status or c["status"]
    if status == "CLOSED" and not all(clearance.values()):
        raise HTTPException(409, "All clearances (manager, IT, finance, HR) are required before closing")
    row = await db.one("UPDATE offboarding_cases SET status = :s, clearance = CAST(:c AS jsonb), exit_interview = coalesce(CAST(:x AS jsonb), exit_interview)"
                       " WHERE id = :i RETURNING *", s=status, c=json.dumps(clearance),
                       x=json.dumps(body.exit_interview) if body.exit_interview else None, i=case_id)
    if status == "CLOSED":
        await db.exec("UPDATE employees SET status = 'EXITED', date_of_exit = :d WHERE id = :e", d=c["last_working_day"], e=c["employee_id"])
        await db.exec("UPDATE users SET is_active = false WHERE employee_id = :e", e=c["employee_id"])
        await audit(db, p, "EXIT_CLOSED", "offboarding_cases", case_id)
    return row


@router.post("/lifecycle/offboarding/{case_id}/fnf")
async def fnf(case_id: int, body: FnfIn, db: DB = Depends(get_db)):
    c = await db.one("SELECT c.*, e.date_of_joining FROM offboarding_cases c JOIN employees e ON e.id = c.employee_id WHERE c.id = :i", i=case_id)
    if not c:
        raise HTTPException(404, "Case not found")
    s = await _structure(db, c["employee_id"])
    lwd = c["last_working_day"]
    el = await db.val("SELECT coalesce(entitled - used - pending, 0) FROM leave_balances WHERE employee_id = :e AND leave_type = 'EL'"
                      " AND year <= :y ORDER BY year DESC LIMIT 1", e=c["employee_id"], y=lwd.year) or 0
    unreturned = await db.val("SELECT coalesce(sum(a.purchase_cost * 0.3), 0) FROM asset_assignments s JOIN it_assets a ON a.id = s.asset_id"
                              " WHERE s.employee_id = :e AND s.returned_at IS NULL", e=c["employee_id"])
    # Exit-month salary is paid exactly once: if that month's payroll already has a payslip (prorated to the LWD), FnF pays
    # 0 days; otherwise FnF pays it and run_batch leaves the employee out of that month (fnf.pending_salary > 0).
    # ponytail: a payslip processed before the exit case existed paid the full month; recover via unlock + re-run.
    in_payroll = await db.val("SELECT count(*) FROM payslips WHERE employee_id = :e AND period_month = :m",
                              e=c["employee_id"], m=lwd.replace(day=1))
    result = pe.full_and_final(s, c["date_of_joining"], lwd, 0 if in_payroll else lwd.day, el, body.notice_shortfall_days,
                               body.asset_recovery or (float(unreturned) if not c["clearance"].get("it") else 0))
    result.update(el_balance=float(el), tenure_years=round((lwd - c["date_of_joining"]).days / 365.25, 2),
                  basic_monthly=float(s.basic), exit_month_paid_by="PAYROLL" if in_payroll else "FNF",
                  pending_salary_days=0 if in_payroll else lwd.day)
    await db.exec("UPDATE offboarding_cases SET fnf = CAST(:f AS jsonb), fnf_amount = :a, status = CASE WHEN status IN ('REQUESTED','APPROVED','CLEARANCE')"
                  " THEN 'FNF_PENDING' ELSE status END WHERE id = :i", f=json.dumps(result), a=result["net_settlement"], i=case_id)
    await notify(db, c["employee_id"], "Full & Final computed", f"Your FnF settlement estimate is ₹{result['net_settlement']:,.0f}.", "LIFECYCLE")
    return result

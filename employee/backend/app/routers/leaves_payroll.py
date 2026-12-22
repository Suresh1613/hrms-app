"""/api/v1/leaves/* and /api/v1/payroll/* (my payslips, PDF, tax regime, Form-16 summary)."""
from datetime import date, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

from ..core import payroll as pe
from ..core import services
from ..core.common import today_ist
from ..core.crypto import mask
from ..core.db import DB
from ..core.pdf import payslip_pdf
from ..core.security import Principal, current_principal, get_db

router = APIRouter(prefix="/api/v1", tags=["leaves", "payroll"])


class LeaveIn(BaseModel):
    leave_type: str = Field(pattern="^(CL|SL|EL|CO|PL|OH)$")
    start_date: date
    end_date: date
    reason: str = Field(min_length=3, max_length=500)
    half_day: bool = False


class CompOffIn(BaseModel):
    work_date: date
    check_in: str = Field(pattern=r"^([01]?\d|2[0-3]):[0-5]\d$")
    check_out: str = Field(pattern=r"^([01]?\d|2[0-3]):[0-5]\d$")
    reason: str = Field(min_length=5, max_length=500)


class RegimeIn(BaseModel):
    regime: str = Field(pattern="^(OLD|NEW)$")
    sec_80c: Decimal = Field(default=Decimal(0), ge=0, le=1_000_000)
    sec_80d: Decimal = Field(default=Decimal(0), ge=0, le=500_000)
    rent_paid_annual: Decimal = Field(default=Decimal(0), ge=0, le=10_000_000)
    home_loan_interest: Decimal = Field(default=Decimal(0), ge=0, le=5_000_000)
    nps_80ccd1b: Decimal = Field(default=Decimal(0), ge=0, le=500_000)


def fiscal_year(d: date) -> str:
    y = d.year if d.month >= 4 else d.year - 1
    return f"{y}-{str(y + 1)[-2:]}"


# ---------------- leaves ----------------
@router.get("/leaves/types")
async def leave_types(db: DB = Depends(get_db)):
    return await db.all("SELECT * FROM leave_types ORDER BY code")


@router.get("/leaves/balances")
async def balances(year: int | None = None, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    if year in (None, today_ist().year):   # credits the year (and its EL carry-forward) on first view after 1 Jan
        await services.ensure_balances(db, p.employee_id, today_ist().year)
    return await db.all("SELECT * FROM v_my_leave_balances WHERE employee_id = :e AND year = :y ORDER BY leave_type",
                        e=p.employee_id, y=year or today_ist().year)


@router.get("/leaves/requests")
async def my_requests(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await db.all("SELECT l.*, t.name AS type_name, t.color FROM leave_requests l JOIN leave_types t ON t.code = l.leave_type"
                        " WHERE l.employee_id = :e ORDER BY l.start_date DESC LIMIT 100", e=p.employee_id)


@router.post("/leaves/requests")
async def apply(body: LeaveIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await services.apply_leave(db, p, body.model_dump(mode="json"))


@router.post("/leaves/requests/{leave_id}/cancel")
async def cancel(leave_id: int, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    lr = await db.one("SELECT * FROM leave_requests WHERE id = :i AND employee_id = :e FOR UPDATE", i=leave_id, e=p.employee_id)
    if not lr or lr["status"] not in ("PENDING_TL", "PENDING_HR", "APPROVED"):
        raise HTTPException(409, "Only pending or approved requests can be cancelled")
    if lr["status"] == "APPROVED" and lr["start_date"] <= today_ist():
        raise HTTPException(409, "Leave already started - ask HR to adjust")
    col = "used" if lr["status"] == "APPROVED" else "pending"
    await db.exec(f"UPDATE leave_balances SET {col} = greatest({col} - :d, 0) WHERE employee_id = :e AND leave_type = :t AND year = :y",
                  d=lr["days"], e=p.employee_id, t=lr["leave_type"], y=lr["start_date"].year)
    await db.exec("UPDATE leave_requests SET status = 'CANCELLED' WHERE id = :i", i=leave_id)
    return {"id": leave_id, "status": "CANCELLED"}


@router.get("/leaves/comp-off")
async def my_comp_offs(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await db.all("SELECT c.*, a.full_name AS approver_name FROM comp_off_requests c LEFT JOIN employees a ON a.id = c.approver_id"
                        " WHERE c.employee_id = :e ORDER BY c.work_date DESC LIMIT 100", e=p.employee_id)


@router.post("/leaves/comp-off")
async def request_comp_off(body: CompOffIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    """Comp-Off credit for a full day worked on a weekend / national holiday; the Team Lead approves in /team."""
    return await services.request_comp_off(db, p, body.model_dump(mode="json"))


@router.get("/leaves/team-calendar")
async def team_calendar(month: date | None = None, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    """Approved/pending leave of my team (peers under my manager + my reports) for overlap planning."""
    m0 = (month or today_ist()).replace(day=1)
    m1 = (m0 + timedelta(days=32)).replace(day=1) - timedelta(days=1)
    rows = await db.all(
        "SELECT l.id, l.employee_id, e.full_name, l.leave_type, l.start_date, l.end_date, l.days, l.status, t.color"
        " FROM leave_requests l JOIN employees e ON e.id = l.employee_id JOIN leave_types t ON t.code = l.leave_type"
        " WHERE l.status IN ('APPROVED','PENDING_TL','PENDING_HR') AND l.start_date <= :m1 AND l.end_date >= :m0"
        " AND (e.manager_id = (SELECT manager_id FROM employees WHERE id = :me) OR e.manager_id = :me OR e.id = :me)"
        " ORDER BY l.start_date", m0=m0, m1=m1, me=p.employee_id)
    holidays = await db.all("SELECT holiday_date, name, type FROM holidays WHERE holiday_date BETWEEN :a AND :b", a=m0, b=m1)
    team_size = await db.val("SELECT count(*) FROM employees e WHERE e.status = 'ACTIVE' AND (e.manager_id = (SELECT manager_id"
                             " FROM employees WHERE id = :me) OR e.manager_id = :me OR e.id = :me)", me=p.employee_id)
    return {"month": m0, "leaves": rows, "holidays": holidays, "team_size": team_size}


# ---------------- payroll ----------------
async def _struct(db: DB, emp_id: int) -> pe.SalaryStructure:
    s = await db.one("SELECT * FROM salary_structures WHERE employee_id = :e AND is_current ORDER BY effective_from DESC LIMIT 1", e=emp_id)
    if not s:
        raise HTTPException(404, "No salary structure")
    return pe.SalaryStructure(s["ctc_annual"], s["basic_monthly"], s["hra_monthly"], s["special_monthly"],
                              s["performance_bonus_annual"] / 12, s["employer_pf_monthly"], s["gratuity_monthly"])


async def _decl(db: DB, emp_id: int, fy: str) -> tuple[dict | None, pe.Declarations]:
    d = await db.one("SELECT * FROM tax_declarations WHERE employee_id = :e AND fiscal_year = :f", e=emp_id, f=fy)
    if not d:
        return None, pe.Declarations()
    return d, pe.Declarations(d["sec_80c"], d["sec_80d"], d["rent_paid_annual"], d["home_loan_interest"], d["nps_80ccd1b"])


@router.get("/payroll/my-payslips")
async def my_payslips(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await db.all("SELECT * FROM v_my_payslips WHERE employee_id = :e ORDER BY period_month DESC", e=p.employee_id)


async def _slip(db: DB, p: Principal, slip_id: int) -> dict:
    s = await db.one("SELECT p.* FROM payslips p JOIN payroll_runs r ON r.id = p.payroll_run_id WHERE p.id = :i AND p.employee_id = :e"
                     " AND r.status IN ('LOCKED','PUBLISHED')", i=slip_id, e=p.employee_id)
    if not s:
        raise HTTPException(404, "Payslip not found")
    return s


@router.get("/payroll/my-payslips/{slip_id}")
async def payslip(slip_id: int, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await _slip(db, p, slip_id)


@router.get("/payroll/my-payslips/{slip_id}/pdf")
async def payslip_download(slip_id: int, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    s = await _slip(db, p, slip_id)
    e = await db.one("SELECT e.full_name, e.emp_code, e.designation, e.uan, e.pan_last4, e.bank_last4, d.name AS department"
                     " FROM employees e JOIN departments d ON d.id = e.department_id WHERE e.id = :e", e=p.employee_id)
    e["pan_masked"], e["bank_masked"] = mask(e["pan_last4"], 10), mask(e["bank_last4"], 12)
    pdf = payslip_pdf(e, s)
    fname = f"Payslip_{e['emp_code']}_{s['period_month']:%Y-%m}.pdf"
    return Response(pdf, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{fname}"'})


@router.get("/payroll/salary-structure")
async def salary_structure(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    s = await _struct(db, p.employee_id)
    return s.as_dict()


@router.get("/payroll/tax-regime")
async def tax_regime(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    fy = fiscal_year(today_ist())
    row, decl = await _decl(db, p.employee_id, fy)
    s = await _struct(db, p.employee_id)
    current = await db.val("SELECT tax_regime FROM employees WHERE id = :e", e=p.employee_id)
    return {"fiscal_year": fy, "current_regime": current, "declaration": row, "comparison": pe.compare_regimes(s, decl)}


@router.put("/payroll/tax-regime")
async def set_tax_regime(body: RegimeIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    fy = fiscal_year(today_ist())
    await db.exec(
        "INSERT INTO tax_declarations (employee_id, fiscal_year, regime, sec_80c, sec_80d, rent_paid_annual, home_loan_interest, nps_80ccd1b)"
        " VALUES (:e, :f, :r, :a, :b, :c, :d, :n) ON CONFLICT (employee_id, fiscal_year) DO UPDATE SET regime = EXCLUDED.regime,"
        " sec_80c = EXCLUDED.sec_80c, sec_80d = EXCLUDED.sec_80d, rent_paid_annual = EXCLUDED.rent_paid_annual,"
        " home_loan_interest = EXCLUDED.home_loan_interest, nps_80ccd1b = EXCLUDED.nps_80ccd1b, status = 'SUBMITTED', updated_at = now()",
        e=p.employee_id, f=fy, r=body.regime, a=body.sec_80c, b=body.sec_80d, c=body.rent_paid_annual, d=body.home_loan_interest,
        n=body.nps_80ccd1b)
    await db.exec("UPDATE employees SET tax_regime = :r WHERE id = :e", r=body.regime, e=p.employee_id)
    return await tax_regime(p, db)


@router.get("/payroll/form16")
async def form16(fy: str = Query(default="", pattern=r"^(\d{4}-\d{2})?$"), p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    fy = fy or fiscal_year(today_ist())
    y0 = int(fy[:4])
    agg = await db.one(
        "SELECT count(*) AS months, coalesce(sum(gross - reimbursements), 0) AS taxable_salary, coalesce(sum(reimbursements), 0) AS reimbursements,"
        " coalesce(sum(basic), 0) AS basic, coalesce(sum(hra), 0) AS hra, coalesce(sum(epf_employee), 0) AS epf,"
        " coalesce(sum(professional_tax), 0) AS professional_tax, coalesce(sum(tds), 0) AS tds_deducted, coalesce(sum(net_pay), 0) AS net_paid"
        " FROM payslips JOIN payroll_runs r ON r.id = payslips.payroll_run_id WHERE payslips.employee_id = :e"
        " AND r.status IN ('LOCKED','PUBLISHED') AND payslips.period_month BETWEEN :a AND :b",
        e=p.employee_id, a=date(y0, 4, 1), b=date(y0 + 1, 3, 1))
    s = await _struct(db, p.employee_id)
    _, decl = await _decl(db, p.employee_id, fy)
    regime = await db.val("SELECT tax_regime FROM employees WHERE id = :e", e=p.employee_id)
    proj = pe.income_tax(s.gross * 12, regime, s.basic * 12, s.hra * 12, decl)
    emp = await db.one("SELECT full_name, emp_code, pan_last4 FROM employees WHERE id = :e", e=p.employee_id)
    return {"fiscal_year": fy, "assessment_year": f"{y0 + 1}-{str(y0 + 2)[-2:]}", "employee": {**emp, "pan_masked": mask(emp["pan_last4"])},
            "employer": {"name": "Creative Genius Solutions Pvt. Ltd.", "tan": "BLRC12345E"}, "part_a": agg,
            "part_b_projection": proj.as_dict(), "regime": regime}

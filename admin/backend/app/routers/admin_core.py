"""/api/v1/admin/overview/*, /admin/employees/*, /admin/settings, /admin/audit-logs/*."""
import json
from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, EmailStr, Field, model_validator

from ..core import crypto
from ..core.audit import audit
from ..core.common import client_ip, today_ist
from ..core.crypto import mask
from ..core.db import DB
from ..core.events import hub, notify
from ..core.payroll import build_structure
from ..core.security import Principal, current_principal, get_db, hash_password, require_roles

router = APIRouter(prefix="/api/v1/admin", tags=["admin"])
super_admin = require_roles("SUPER_ADMIN")


class EmployeeIn(BaseModel):
    first_name: str = Field(min_length=1, max_length=60)
    last_name: str = Field(min_length=1, max_length=60)
    email: EmailStr
    phone: str | None = Field(default=None, pattern=r"^\+?[0-9 ]{10,16}$")
    gender: str = Field(default="O", pattern="^(M|F|O)$")
    department_id: int
    designation: str = Field(min_length=2, max_length=80)
    grade: str = Field(pattern="^L[1-7]$")
    manager_id: int | None = None
    work_mode: str = Field(default="HYBRID", pattern="^(WFH|HYBRID|OFFICE)$")
    location: str = Field(default="Bengaluru", max_length=40)
    date_of_joining: date
    ctc_annual: float = Field(gt=300000, le=50_000_000)
    role: str = Field(default="EMPLOYEE", pattern="^(HR_MANAGER|TEAM_LEAD|EMPLOYEE)$")
    pan: str | None = Field(default=None, pattern=r"^[A-Z]{5}[0-9]{4}[A-Z]$")
    aadhaar: str | None = Field(default=None, pattern=r"^[2-9][0-9]{11}$")
    bank_account: str | None = Field(default=None, pattern=r"^[0-9]{9,18}$")
    bank_ifsc: str | None = Field(default=None, pattern=r"^[A-Z]{4}0[A-Z0-9]{6}$")
    skills: list[str] = Field(default_factory=list, max_length=25)


class EmployeePatch(BaseModel):
    designation: str | None = Field(default=None, max_length=80)
    grade: str | None = Field(default=None, pattern="^L[1-7]$")
    department_id: int | None = None
    manager_id: int | None = None
    work_mode: str | None = Field(default=None, pattern="^(WFH|HYBRID|OFFICE)$")
    location: str | None = Field(default=None, max_length=40)
    status: str | None = Field(default=None, pattern="^(ONBOARDING|ACTIVE|NOTICE|EXITED)$")
    ctc_annual: float | None = Field(default=None, gt=300000, le=50_000_000)


class RoleIn(BaseModel):
    role: str = Field(pattern="^(SUPER_ADMIN|HR_MANAGER|TEAM_LEAD|EMPLOYEE)$")


class SettingsIn(BaseModel):
    enforce_mfa: bool
    session_idle_minutes: int = Field(ge=5, le=240)


HHMM = r"^([01][0-9]|2[0-3]):[0-5][0-9]$"


class ShiftIn(BaseModel):
    start: str = Field(pattern=HHMM)
    end: str = Field(pattern=HHMM)
    timezone: Literal["Asia/Kolkata"] = "Asia/Kolkata"
    grace_minutes: int = Field(ge=0, le=120)

    @model_validator(mode="after")
    def _order(self):
        if self.end <= self.start:  # zero-padded HH:MM compares correctly as text
            raise ValueError("Shift end must be after shift start")
        return self


class StatutoryIn(BaseModel):
    pf_rate: float = Field(ge=0, le=0.24)
    pf_wage_ceiling: int = Field(ge=0, le=100_000)
    esi_threshold: int = Field(ge=0, le=100_000)
    esi_employee_rate: float = Field(ge=0, le=0.05)
    esi_employer_rate: float = Field(ge=0, le=0.10)
    pt_state: Literal["Karnataka"] = "Karnataka"  # the payroll engine only implements the Karnataka PT slab


# ---------------- overview ----------------
@router.get("/overview")
async def overview(db: DB = Depends(get_db)):
    t = today_ist()
    k = await db.one(
        "SELECT (SELECT count(*) FROM employees WHERE status IN ('ACTIVE','NOTICE')) AS headcount,"
        " (SELECT count(*) FROM employees WHERE status = 'ONBOARDING') AS onboarding,"
        " (SELECT count(*) FROM employees WHERE status = 'NOTICE') AS on_notice,"
        " (SELECT count(*) FROM attendance_logs WHERE work_date = :t AND check_in IS NOT NULL) AS checked_in_today,"
        " (SELECT count(*) FROM attendance_logs WHERE work_date = :t AND check_in IS NOT NULL AND work_mode = 'WFH') AS wfh_today,"
        " (SELECT count(*) FROM attendance_logs WHERE work_date = :t AND check_in IS NOT NULL AND work_mode = 'OFFICE') AS office_today,"
        " (SELECT count(*) FROM attendance_logs WHERE work_date = :t AND is_late) AS late_today,"
        " (SELECT count(DISTINCT employee_id) FROM leave_requests WHERE status = 'APPROVED' AND :t BETWEEN start_date AND end_date) AS on_leave_today,"
        " (SELECT count(*) FROM leave_requests WHERE status IN ('PENDING_TL','PENDING_HR')) AS pending_leaves,"
        " (SELECT count(*) FROM helpdesk_tickets WHERE status IN ('OPEN','IN_PROGRESS','WAITING')) AS open_tickets,"
        " (SELECT count(*) FROM helpdesk_tickets WHERE status IN ('OPEN','IN_PROGRESS','WAITING') AND sla_due_at < now()) AS sla_breaches,"
        " (SELECT count(*) FROM job_requisitions WHERE status = 'OPEN') AS open_requisitions,"
        " (SELECT count(*) FROM candidates WHERE stage NOT IN ('HIRED','REJECTED')) AS active_candidates,"
        " (SELECT count(*) FROM mv_attrition_features WHERE risk_band IN ('High','Critical')) AS high_flight_risk,"
        " (SELECT count(*) FROM expense_claims WHERE status = 'PENDING_FINANCE') AS expenses_pending_finance", t=t)
    last_run = await db.one("SELECT * FROM payroll_runs ORDER BY period_month DESC LIMIT 1")
    depts = await db.all("SELECT * FROM v_department_headcount ORDER BY headcount DESC")
    trend = await db.all("SELECT work_date, sum(present) AS present, sum(wfh) AS wfh, sum(office) AS office, sum(late) AS late,"
                         " sum(on_leave) AS on_leave FROM v_attendance_daily WHERE work_date >= :s GROUP BY work_date ORDER BY work_date",
                         s=t - timedelta(days=30))
    payroll_trend = await db.all("SELECT period_month, total_gross, total_net, employee_count, status FROM payroll_runs ORDER BY period_month")
    risk = await db.all("SELECT risk_band, count(*) AS n FROM mv_attrition_features GROUP BY risk_band")
    return {"kpis": k, "last_payroll": last_run, "departments": depts, "attendance_trend": trend, "payroll_trend": payroll_trend,
            "risk_distribution": risk, "online_admins": hub.online}


@router.get("/overview/org-pulse")
async def org_pulse(db: DB = Depends(get_db)):
    t = today_ist()
    split = await db.all(
        "SELECT d.name AS department, count(a.id) FILTER (WHERE a.check_in IS NOT NULL AND a.work_mode = 'OFFICE') AS office,"
        " count(a.id) FILTER (WHERE a.check_in IS NOT NULL AND a.work_mode = 'WFH') AS wfh,"
        " count(e.id) FILTER (WHERE e.status IN ('ACTIVE','NOTICE')) AS headcount FROM departments d"
        " LEFT JOIN employees e ON e.department_id = d.id LEFT JOIN attendance_logs a ON a.employee_id = e.id AND a.work_date = :t"
        " GROUP BY d.name ORDER BY d.name", t=t)
    feed = await db.all("SELECT e.emp_code, e.full_name, d.name AS department, a.check_in, a.work_mode, a.is_late, a.face_verified"
                        " FROM attendance_logs a JOIN employees e ON e.id = a.employee_id JOIN departments d ON d.id = e.department_id"
                        " WHERE a.work_date = :t AND a.check_in IS NOT NULL ORDER BY a.check_in DESC LIMIT 25", t=t)
    breaches = await db.all("SELECT t.id, t.ticket_no, t.subject, t.priority, t.team, t.sla_due_at, e.full_name AS requester"
                            " FROM helpdesk_tickets t JOIN employees e ON e.id = t.employee_id WHERE t.status IN ('OPEN','IN_PROGRESS','WAITING')"
                            " AND t.sla_due_at < now() + interval '2 hours' ORDER BY t.sla_due_at LIMIT 15")
    sentiment = await db.all("SELECT date_trunc('week', created_at)::date AS week, count(*) FILTER (WHERE sentiment = 'POSITIVE') AS positive,"
                             " count(*) FILTER (WHERE sentiment = 'NEUTRAL') AS neutral, count(*) FILTER (WHERE sentiment = 'NEGATIVE') AS negative"
                             " FROM helpdesk_tickets WHERE created_at >= now() - interval '8 weeks' GROUP BY 1 ORDER BY 1")
    tickets_by_cat = await db.all("SELECT category, count(*) AS n FROM helpdesk_tickets WHERE status IN ('OPEN','IN_PROGRESS','WAITING')"
                                  " GROUP BY category ORDER BY n DESC")
    return {"date": t, "department_split": split, "checkin_feed": feed, "sla_alerts": breaches, "sentiment": sentiment,
            "open_tickets_by_category": tickets_by_cat}


# ---------------- employees ----------------
@router.get("/departments")
async def departments(db: DB = Depends(get_db)):
    return await db.all("SELECT d.*, h.full_name AS head_name, v.headcount FROM departments d LEFT JOIN employees h ON h.id = d.head_employee_id"
                        " LEFT JOIN v_department_headcount v ON v.department_id = d.id ORDER BY d.name")


@router.get("/employees")
async def employees(q: str = "", department_id: int | None = None, status: str | None = None, role: str | None = None,
                    work_mode: str | None = None, page: int = Query(1, ge=1), size: int = Query(25, ge=1, le=200), db: DB = Depends(get_db)):
    where, params = ["(:q = '' OR e.full_name ILIKE '%' || :q || '%' OR e.emp_code ILIKE '%' || :q || '%' OR e.email ILIKE '%' || :q || '%')"], {"q": q.strip()}
    for col, val in (("e.department_id", department_id), ("e.status", status), ("u.role", role), ("e.work_mode", work_mode)):
        if val:
            key = col.split(".")[1]
            where.append(f"{col} = :{key}")
            params[key] = val
    w = " AND ".join(where)
    base = (" FROM employees e JOIN departments d ON d.id = e.department_id JOIN users u ON u.employee_id = e.id"
            " LEFT JOIN employees m ON m.id = e.manager_id LEFT JOIN mv_attrition_features f ON f.employee_id = e.id WHERE " + w)
    total = await db.val("SELECT count(*)" + base, **params)
    rows = await db.all("SELECT e.id, e.emp_code, e.full_name, e.email, e.designation, e.grade, e.work_mode, e.location, e.status,"
                        " e.date_of_joining, e.ctc_annual, d.name AS department, u.role, u.mfa_enabled, u.is_active, m.full_name AS manager_name,"
                        " f.risk_score, f.risk_band" + base + " ORDER BY e.emp_code LIMIT :lim OFFSET :off",
                        **params, lim=size, off=(page - 1) * size)
    return {"items": rows, "total": total, "page": page, "size": size}


@router.get("/employees/{emp_id:int}")
async def employee(emp_id: int, db: DB = Depends(get_db)):
    e = await db.one("SELECT e.*, d.name AS department, m.full_name AS manager_name, u.role, u.mfa_enabled, u.last_login_at, u.is_active"
                     " FROM employees e JOIN departments d ON d.id = e.department_id JOIN users u ON u.employee_id = e.id"
                     " LEFT JOIN employees m ON m.id = e.manager_id WHERE e.id = :i", i=emp_id)
    if not e:
        raise HTTPException(404, "Employee not found")
    for k in ("pan_enc", "aadhaar_enc", "bank_account_enc"):
        e.pop(k)
    e["pan_masked"], e["aadhaar_masked"], e["bank_masked"] = mask(e.pop("pan_last4")), mask(e.pop("aadhaar_last4"), 12), mask(e.pop("bank_last4"), 12)
    e["salary"] = await db.one("SELECT * FROM salary_structures WHERE employee_id = :i AND is_current ORDER BY effective_from DESC LIMIT 1", i=emp_id)
    e["risk"] = await db.one("SELECT * FROM mv_attrition_features WHERE employee_id = :i", i=emp_id)
    e["leave_balances"] = await db.all("SELECT * FROM v_my_leave_balances WHERE employee_id = :i AND year = :y", i=emp_id, y=today_ist().year)
    e["assets"] = await db.all("SELECT a.asset_tag, a.asset_type, a.brand, a.model, s.assigned_at FROM asset_assignments s"
                               " JOIN it_assets a ON a.id = s.asset_id WHERE s.employee_id = :i AND s.returned_at IS NULL", i=emp_id)
    e["reports"] = await db.all("SELECT id, emp_code, full_name, designation FROM employees WHERE manager_id = :i ORDER BY full_name", i=emp_id)
    return e


@router.get("/employees/{emp_id}/pii")
async def reveal_pii(emp_id: int, request: Request, p: Principal = Depends(super_admin), db: DB = Depends(get_db)):
    e = await db.one("SELECT pan_enc, aadhaar_enc, bank_account_enc, bank_ifsc FROM employees WHERE id = :i", i=emp_id)
    if not e:
        raise HTTPException(404, "Employee not found")
    await audit(db, p, "PII_REVEALED", "employees", emp_id, ip=client_ip(request))
    return {"pan": crypto.decrypt(e["pan_enc"]), "aadhaar": crypto.decrypt(e["aadhaar_enc"]),
            "bank_account": crypto.decrypt(e["bank_account_enc"]), "bank_ifsc": e["bank_ifsc"]}


@router.post("/employees")
async def create_employee(body: EmployeeIn, request: Request, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    if body.role != "EMPLOYEE" and p.role != "SUPER_ADMIN":
        raise HTTPException(403, "Only a Super Admin can create accounts with an elevated role")
    if await db.val("SELECT count(*) FROM users WHERE email = :e", e=body.email.lower()):
        raise HTTPException(409, "Email already exists")
    n = await db.val("SELECT coalesce(max(substring(emp_code from 5)::int), 0) + 1 FROM employees")
    code = f"CGS-{n:04d}"
    struct = build_structure(body.ctc_annual)
    status = "ONBOARDING" if body.date_of_joining > today_ist() else "ACTIVE"
    emp = await db.one(
        "INSERT INTO employees (emp_code, first_name, last_name, email, phone, gender, department_id, designation, grade, manager_id,"
        " work_mode, location, date_of_joining, status, skills, ctc_annual, pan_enc, aadhaar_enc, bank_account_enc, pan_last4,"
        " aadhaar_last4, bank_last4, bank_ifsc) VALUES (:c, :fn, :ln, :em, :ph, :g, :d, :des, :gr, :m, :wm, :loc, :doj, :st, :sk, :ctc,"
        " :pan, :aad, :bank, :p4, :a4, :b4, :ifsc) RETURNING id, emp_code, full_name",
        c=code, fn=body.first_name, ln=body.last_name, em=body.email.lower(), ph=body.phone, g=body.gender, d=body.department_id,
        des=body.designation, gr=body.grade, m=body.manager_id, wm=body.work_mode, loc=body.location, doj=body.date_of_joining, st=status,
        sk=body.skills, ctc=body.ctc_annual, pan=crypto.encrypt(body.pan), aad=crypto.encrypt(body.aadhaar),
        bank=crypto.encrypt(body.bank_account), p4=body.pan[-4:] if body.pan else None, a4=body.aadhaar[-4:] if body.aadhaar else None,
        b4=body.bank_account[-4:] if body.bank_account else None, ifsc=body.bank_ifsc)
    import secrets
    temp = "Cgs!" + secrets.token_urlsafe(9)
    await db.exec("INSERT INTO users (employee_id, email, password_hash, role, must_change_password) VALUES (:e, :m, :h, :r, true)",
                  e=emp["id"], m=body.email.lower(), h=hash_password(temp), r=body.role)
    await db.exec("INSERT INTO salary_structures (employee_id, effective_from, ctc_annual, basic_monthly, hra_monthly, special_monthly,"
                  " employer_pf_monthly, gratuity_monthly, performance_bonus_annual) VALUES (:e, :f, :c, :b, :h, :s, :pf, :g, :bo)",
                  e=emp["id"], f=body.date_of_joining, c=struct.ctc_annual, b=struct.basic, h=struct.hra, s=struct.special,
                  pf=struct.employer_pf, g=struct.gratuity, bo=struct.bonus * 12)
    # Pro-rated from the HR-governed leave_types quotas (Parental Leave is granted on request, not accrued).
    await db.exec("INSERT INTO leave_balances (employee_id, leave_type, year, entitled) SELECT :e, code, :y,"
                  " round(annual_quota * CAST(:m AS int) / 12 * 2) / 2 FROM leave_types WHERE code <> 'PL'",
                  e=emp["id"], y=body.date_of_joining.year, m=13 - body.date_of_joining.month)
    tasks = [("Offer letter acceptance", "PRE_JOINING", "HR"), ("Background verification", "PRE_JOINING", "HR"),
             ("PAN & Aadhaar KYC verification", "KYC", "HR"), ("Bank account & UAN details", "KYC", "EMPLOYEE"),
             ("Laptop & accessories allocation", "IT_ASSET", "IT"), ("Email, SSO & MFA setup", "IT_ASSET", "IT"),
             ("Buddy assignment & team intro", "ORIENTATION", "MANAGER"), ("POSH & security induction", "ORIENTATION", "EMPLOYEE")]
    for i, (t, c, o) in enumerate(tasks):
        await db.exec("INSERT INTO onboarding_tasks (employee_id, title, category, owner_team, due_date) VALUES (:e, :t, :c, :o, :d)",
                      e=emp["id"], t=t, c=c, o=o, d=body.date_of_joining - timedelta(days=max(0, 7 - i)))
    posh = await db.val("SELECT id FROM lms_courses WHERE code = 'POSH-001'")
    if posh:
        await db.exec("INSERT INTO lms_enrollments (course_id, employee_id) VALUES (:c, :e) ON CONFLICT DO NOTHING", c=posh, e=emp["id"])
    await audit(db, p, "EMPLOYEE_CREATED", "employees", emp["id"], {"emp_code": code, "role": body.role}, client_ip(request))
    return {**emp, "temporary_password": temp, "status": status, "onboarding_tasks": len(tasks)}


@router.patch("/employees/{emp_id}")
async def update_employee(emp_id: int, body: EmployeePatch, request: Request, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    data = body.model_dump(exclude_none=True)
    if not data:
        return {"ok": True}
    target_role = await db.val("SELECT role FROM users WHERE employee_id = :e", e=emp_id)
    if target_role is None:
        raise HTTPException(404, "Employee not found")
    if p.role != "SUPER_ADMIN" and (target_role == "SUPER_ADMIN" or (target_role == "HR_MANAGER" and "status" in data)):
        raise HTTPException(403, "Only a Super Admin can change this account")
    if emp_id == p.employee_id and data.keys() & {"status", "ctc_annual", "grade"}:
        raise HTTPException(403, "You cannot change your own status, grade or CTC")
    if data.get("manager_id") == emp_id:
        raise HTTPException(400, "An employee cannot report to themselves")
    if "manager_id" in data:  # serialise manager changes so two concurrent PATCHes cannot each pass the check and form a cycle
        await db.exec("SELECT pg_advisory_xact_lock(hashtext('employees.manager_id'))")
    if "manager_id" in data and await db.val(
            "WITH RECURSIVE up AS (SELECT id, manager_id FROM employees WHERE id = :m"
            " UNION SELECT e.id, e.manager_id FROM employees e JOIN up ON e.id = up.manager_id)"
            " SELECT EXISTS (SELECT 1 FROM up WHERE id = :e)", m=data["manager_id"], e=emp_id):
        raise HTTPException(400, "That manager reports (directly or indirectly) to this employee - it would create a reporting cycle")
    sets = ", ".join(f"{k} = :{k}" for k in data)
    row = await db.one(f"UPDATE employees SET {sets}, updated_at = now() WHERE id = :id RETURNING id, emp_code, status", **data, id=emp_id)
    if not row:
        raise HTTPException(404, "Employee not found")
    if "ctc_annual" in data:
        s = build_structure(data["ctc_annual"])
        await db.exec("UPDATE salary_structures SET is_current = false WHERE employee_id = :e", e=emp_id)
        await db.exec("INSERT INTO salary_structures (employee_id, effective_from, ctc_annual, basic_monthly, hra_monthly, special_monthly,"
                      " employer_pf_monthly, gratuity_monthly, performance_bonus_annual) VALUES (:e, :f, :c, :b, :h, :s, :pf, :g, :bo)",
                      e=emp_id, f=today_ist().replace(day=1), c=s.ctc_annual, b=s.basic, h=s.hra, s=s.special, pf=s.employer_pf,
                      g=s.gratuity, bo=s.bonus * 12)
    if data.get("status") == "EXITED":
        await db.exec("UPDATE users SET is_active = false WHERE employee_id = :e", e=emp_id)
        await db.exec("UPDATE employees SET date_of_exit = coalesce(date_of_exit, current_date) WHERE id = :e", e=emp_id)
    await audit(db, p, "EMPLOYEE_UPDATED", "employees", emp_id, data, client_ip(request))
    return row


@router.put("/employees/{emp_id}/role")
async def set_role(emp_id: int, body: RoleIn, request: Request, p: Principal = Depends(super_admin), db: DB = Depends(get_db)):
    if emp_id == p.employee_id:
        raise HTTPException(400, "You cannot change your own role")
    old = await db.val("SELECT role FROM users WHERE employee_id = :e", e=emp_id)
    if old is None:
        raise HTTPException(404, "Employee not found")
    await db.exec("UPDATE users SET role = :r WHERE employee_id = :e", r=body.role, e=emp_id)
    await db.exec("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = (SELECT id FROM users WHERE employee_id = :e)"
                  " AND revoked_at IS NULL", e=emp_id)
    await audit(db, p, "ROLE_CHANGED", "users", emp_id, {"from": old, "to": body.role}, client_ip(request))
    await notify(db, emp_id, "Your access role changed", f"Your role is now {body.role.replace('_', ' ').title()}. Please sign in again.", "SECURITY")
    return {"employee_id": emp_id, "role": body.role, "previous": old}


@router.get("/employees/org-chart")
async def org_chart(root: int | None = None, depth: int = Query(2, ge=1, le=4), db: DB = Depends(get_db)):
    if root is None:
        root = await db.val("SELECT id FROM employees WHERE manager_id IS NULL ORDER BY id LIMIT 1")
    rows = await db.all(
        "WITH RECURSIVE t AS (SELECT id, 0 AS lvl FROM employees WHERE id = :r UNION ALL"
        " SELECT e.id, t.lvl + 1 FROM employees e JOIN t ON e.manager_id = t.id WHERE t.lvl < :d AND e.status <> 'EXITED')"
        " SELECT e.id, e.emp_code, e.full_name, e.designation, d.name AS department, e.work_mode, u.role, e.manager_id, t.lvl,"
        " f.risk_band, (SELECT count(*) FROM employees c WHERE c.manager_id = e.id) AS reports FROM t JOIN employees e ON e.id = t.id"
        " JOIN departments d ON d.id = e.department_id JOIN users u ON u.employee_id = e.id"
        " LEFT JOIN mv_attrition_features f ON f.employee_id = e.id ORDER BY t.lvl, e.full_name", r=root, d=depth)
    if not rows:
        raise HTTPException(404, "Not found")
    nodes = {r["id"]: {**r, "children": []} for r in rows}
    for r in rows[1:]:
        if r["manager_id"] in nodes:
            nodes[r["manager_id"]]["children"].append(nodes[r["id"]])
    return {"root": nodes[root]}


# ---------------- settings & audit ----------------
@router.get("/settings")
async def get_settings(db: DB = Depends(get_db)):
    return {r["key"]: r["value"] for r in await db.all("SELECT key, value FROM org_settings")}


async def _put_setting(db: DB, p: Principal, key: str, body: BaseModel, request: Request) -> dict:
    value = body.model_dump()
    await db.exec("INSERT INTO org_settings (key, value, updated_by) VALUES (:k, CAST(:v AS jsonb), :u)"
                  " ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()",
                  k=key, v=json.dumps(value), u=p.user_id)
    await audit(db, p, f"{key.upper()}_SETTINGS_CHANGED", "org_settings", key, value, client_ip(request))
    return value


@router.put("/settings/security")
async def put_security(body: SettingsIn, request: Request, p: Principal = Depends(super_admin), db: DB = Depends(get_db)):
    return await _put_setting(db, p, "security", body, request)


@router.put("/settings/shift")
async def put_shift(body: ShiftIn, request: Request, p: Principal = Depends(super_admin), db: DB = Depends(get_db)):
    return await _put_setting(db, p, "shift", body, request)


@router.put("/settings/statutory")
async def put_statutory(body: StatutoryIn, request: Request, p: Principal = Depends(super_admin), db: DB = Depends(get_db)):
    return await _put_setting(db, p, "statutory", body, request)


@router.get("/audit-logs")
async def audit_logs(action: str | None = None, q: str = "", page: int = Query(1, ge=1), size: int = Query(50, ge=1, le=200),
                     p: Principal = Depends(super_admin), db: DB = Depends(get_db)):
    where = "WHERE (:a = '' OR action = :a) AND (:q = '' OR actor_email ILIKE '%' || :q || '%' OR entity ILIKE '%' || :q || '%')"
    total = await db.val(f"SELECT count(*) FROM audit_logs {where}", a=action or "", q=q)
    rows = await db.all(f"SELECT * FROM audit_logs {where} ORDER BY occurred_at DESC LIMIT :l OFFSET :o", a=action or "", q=q, l=size, o=(page - 1) * size)
    actions = [r["action"] for r in await db.all("SELECT DISTINCT action FROM audit_logs ORDER BY 1")]
    return {"items": rows, "total": total, "actions": actions}


# ---------------- admin notifications (bell) ----------------
@router.get("/notifications")
async def notifications(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    rows = await db.all("SELECT * FROM notifications WHERE employee_id = :e ORDER BY created_at DESC LIMIT 30", e=p.employee_id)
    return {"items": rows, "unread": sum(1 for r in rows if not r["is_read"])}


@router.post("/notifications/read")
async def notifications_read(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    await db.exec("UPDATE notifications SET is_read = true WHERE employee_id = :e AND NOT is_read", e=p.employee_id)
    return {"ok": True}

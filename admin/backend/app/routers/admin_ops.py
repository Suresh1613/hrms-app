"""/api/v1/admin/{attendance,leaves,performance,expenses,assets,helpdesk,lms,policies}/*"""
from datetime import date, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from ..core import rag, services
from ..core.audit import audit
from ..core.common import client_ip, today_ist
from ..core.db import DB
from ..core.events import notify, publish
from ..core.security import Principal, current_principal, get_db

router = APIRouter(prefix="/api/v1/admin", tags=["admin-ops"])


class Decision(BaseModel):
    approve: bool
    comment: str | None = Field(default=None, max_length=500)


class HolidayIn(BaseModel):
    holiday_date: date
    name: str = Field(min_length=2, max_length=80)
    type: str = Field(pattern="^(NATIONAL|RESTRICTED)$")


class CycleIn(BaseModel):
    name: str = Field(min_length=3, max_length=40)
    start_date: date
    end_date: date


class CycleStatusIn(BaseModel):
    status: Literal["ACTIVE", "CLOSED"]


class LeaveTypePatch(BaseModel):
    annual_quota: float | None = Field(default=None, ge=0, le=365)
    carry_forward: bool | None = None
    requires_document: bool | None = None


class AssetIn(BaseModel):
    asset_type: str = Field(pattern="^(LAPTOP|MONITOR|PERIPHERAL|LICENSE|PHONE)$")
    brand: str = Field(max_length=40)
    model: str = Field(max_length=80)
    serial_number: str = Field(min_length=4, max_length=60)
    purchase_date: date
    purchase_cost: float = Field(gt=0)
    warranty_until: date | None = None


class AssignIn(BaseModel):
    employee_id: int


class AssetStatusIn(BaseModel):
    status: str = Field(pattern="^(AVAILABLE|IN_REPAIR|RETIRED)$")
    repair_status: str | None = Field(default=None, max_length=200)
    condition_in: str | None = Field(default=None, max_length=60)


class TicketPatch(BaseModel):
    status: str | None = Field(default=None, pattern="^(OPEN|IN_PROGRESS|WAITING|RESOLVED|CLOSED)$")
    assignee_id: int | None = None
    priority: str | None = Field(default=None, pattern="^P[1-4]$")
    category: str | None = Field(default=None, pattern="^(IT_HARDWARE|IT_SOFTWARE|IT_ACCESS|HR_PAYROLL|HR_LEAVE|HR_POLICY|FACILITIES)$")


class CommentIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)
    is_internal: bool = False


class CourseIn(BaseModel):
    code: str = Field(pattern=r"^[A-Z]{2,5}-\d{3}$")
    title: str = Field(min_length=3, max_length=120)
    track: str = Field(pattern="^(CLOUD|PYTHON|REACT_TS|AI_ML|SECURITY|POSH)$")
    level: str = Field(pattern="^(BEGINNER|INTERMEDIATE|ADVANCED)$")
    duration_hours: int = Field(ge=1, le=200)
    description: str = Field(max_length=1000)
    skills: list[Annotated[str, Field(max_length=40)]] = Field(default_factory=list, max_length=25)
    mandatory: bool = False


class AssignCourse(BaseModel):
    department_id: int | None = None


class PolicyIn(BaseModel):
    code: str = Field(pattern=r"^[A-Z_]{3,20}$")
    title: str = Field(min_length=3, max_length=120)
    category: str = Field(max_length=40)
    version: str = Field(default="1.0", max_length=20)
    content: str = Field(min_length=50, max_length=200_000)


# ---------------- attendance ----------------
@router.get("/attendance/summary")
async def attendance_summary(days: int = Query(30, ge=7, le=90), db: DB = Depends(get_db)):
    since = today_ist() - timedelta(days=days)
    by_dept = await db.all("SELECT department, sum(present) AS present, sum(wfh) AS wfh, sum(office) AS office, sum(late) AS late,"
                           " round(avg(avg_overtime_hours), 2) AS avg_overtime_hours FROM v_attendance_daily WHERE work_date >= :s"
                           " GROUP BY department ORDER BY department", s=since)
    heat = await db.all("SELECT extract(isodow FROM work_date)::int AS dow, extract(hour FROM check_in)::int AS hour, count(*) AS n"
                        " FROM attendance_logs WHERE work_date >= :s AND check_in IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 2", s=since)
    out_heat = await db.all("SELECT extract(isodow FROM work_date)::int AS dow, extract(hour FROM check_out)::int AS hour, count(*) AS n"
                            " FROM attendance_logs WHERE work_date >= :s AND check_out IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 2", s=since)
    overtime = await db.all("SELECT e.emp_code, e.full_name, d.name AS department, round(sum(a.overtime_minutes) / 60.0, 1) AS overtime_hours"
                            " FROM attendance_logs a JOIN employees e ON e.id = a.employee_id JOIN departments d ON d.id = e.department_id"
                            " WHERE a.work_date >= :s GROUP BY e.id, d.name ORDER BY overtime_hours DESC LIMIT 15", s=since)
    return {"by_department": by_dept, "checkin_heatmap": heat, "checkout_heatmap": out_heat, "top_overtime": overtime}


@router.get("/attendance/live")
async def attendance_live(db: DB = Depends(get_db)):
    return await db.all("SELECT e.emp_code, e.full_name, d.name AS department, a.check_in, a.check_out, a.work_mode, a.is_late, a.source"
                        " FROM attendance_logs a JOIN employees e ON e.id = a.employee_id JOIN departments d ON d.id = e.department_id"
                        " WHERE a.work_date = :t AND a.check_in IS NOT NULL ORDER BY a.check_in DESC LIMIT 100", t=today_ist())


@router.get("/attendance/regularizations")
async def regularizations(db: DB = Depends(get_db)):
    return await db.all("SELECT a.*, e.full_name, e.emp_code, m.full_name AS manager_name FROM attendance_logs a JOIN employees e ON e.id = a.employee_id"
                        " LEFT JOIN employees m ON m.id = e.manager_id WHERE a.regularization_status = 'PENDING' ORDER BY a.work_date")


@router.post("/attendance/regularizations/{att_id}/decision")
async def reg_decision(att_id: int, body: Decision, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await services.decide_regularization(db, p, att_id, body.approve, body.comment)


# ---------------- leaves ----------------
@router.get("/leaves")
async def leaves(status: str = "PENDING_HR", page: int = Query(1, ge=1), size: int = Query(50, ge=1, le=200), db: DB = Depends(get_db)):
    rows = await db.all("SELECT l.*, e.full_name, e.emp_code, d.name AS department, t.name AS type_name, t.color FROM leave_requests l"
                        " JOIN employees e ON e.id = l.employee_id JOIN departments d ON d.id = e.department_id JOIN leave_types t ON t.code = l.leave_type"
                        " WHERE (:s = 'ALL' OR l.status = :s) ORDER BY l.start_date DESC LIMIT :l OFFSET :o", s=status, l=size, o=(page - 1) * size)
    total = await db.val("SELECT count(*) FROM leave_requests WHERE (:s = 'ALL' OR status = :s)", s=status)
    stats = await db.all("SELECT status, count(*) AS n FROM leave_requests GROUP BY status")
    by_type = await db.all("SELECT leave_type, sum(days) AS days FROM leave_requests WHERE status = 'APPROVED' AND start_date >= :s"
                           " GROUP BY leave_type", s=today_ist() - timedelta(days=90))
    return {"items": rows, "total": total, "page": page, "size": size, "stats": stats, "by_type": by_type}


@router.post("/leaves/{leave_id}/decision")
async def leave_decision(leave_id: int, body: Decision, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await services.decide_leave(db, p, leave_id, body.approve, body.comment, "HR")


@router.get("/leaves/holidays")
async def holidays(db: DB = Depends(get_db)):
    return await db.all("SELECT * FROM holidays ORDER BY holiday_date")


@router.post("/leaves/holidays")
async def add_holiday(body: HolidayIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    row = await db.one("INSERT INTO holidays (holiday_date, name, type) VALUES (:d, :n, :t) ON CONFLICT DO NOTHING RETURNING *",
                       d=body.holiday_date, n=body.name, t=body.type)
    await audit(db, p, "HOLIDAY_ADDED", "holidays", body.holiday_date)
    return row or {"duplicate": True}


@router.get("/leaves/types")
async def leave_types(db: DB = Depends(get_db)):
    return await db.all("SELECT * FROM leave_types ORDER BY code")


@router.patch("/leaves/types/{code}")
async def update_leave_type(code: str, body: LeaveTypePatch, request: Request, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    data = body.model_dump(exclude_none=True)
    if not data:
        raise HTTPException(400, "Nothing to update")
    row = await db.one("UPDATE leave_types SET annual_quota = coalesce(CAST(:q AS numeric), annual_quota),"
                       " carry_forward = coalesce(CAST(:cf AS boolean), carry_forward),"
                       " requires_document = coalesce(CAST(:rd AS boolean), requires_document) WHERE code = :c RETURNING *",
                       q=body.annual_quota, cf=body.carry_forward, rd=body.requires_document, c=code.upper())
    if not row:
        raise HTTPException(404, "Leave type not found")
    await audit(db, p, "LEAVE_TYPE_UPDATED", "leave_types", row["code"], data, client_ip(request))
    return row


# ---------------- performance ----------------
@router.get("/performance")
async def performance(cycle_id: int | None = None, db: DB = Depends(get_db)):
    cycles = await db.all("SELECT * FROM okr_cycles ORDER BY start_date DESC")
    cid = cycle_id or next((c["id"] for c in cycles if c["status"] == "CLOSED"), cycles[0]["id"] if cycles else None)
    dist = await db.all("SELECT rating, count(*) AS n FROM performance_reviews WHERE cycle_id = :c AND review_type = 'MANAGER' GROUP BY rating ORDER BY rating", c=cid)
    by_dept = await db.all("SELECT d.name AS department, round(avg(r.rating), 2) AS avg_rating, count(*) AS reviews,"
                           " round(avg(r.increment_recommendation), 1) AS avg_increment FROM performance_reviews r JOIN employees e ON e.id = r.employee_id"
                           " JOIN departments d ON d.id = e.department_id WHERE r.cycle_id = :c AND r.review_type = 'MANAGER' GROUP BY d.name ORDER BY 2 DESC", c=cid)
    okr = await db.all("SELECT d.name AS department, round(avg(o.progress), 1) AS avg_progress, count(*) FILTER (WHERE o.status IN ('AT_RISK','OFF_TRACK')) AS at_risk"
                       " FROM okrs o JOIN employees e ON e.id = o.employee_id JOIN departments d ON d.id = e.department_id"
                       " WHERE o.cycle_id = (SELECT id FROM okr_cycles WHERE status = 'ACTIVE' LIMIT 1) GROUP BY d.name ORDER BY 2")
    top = await db.all("SELECT e.emp_code, e.full_name, d.name AS department, r.rating, r.increment_recommendation,"
                       " (SELECT round(avg(rating), 2) FROM performance_reviews pr WHERE pr.employee_id = e.id AND pr.review_type = 'PEER' AND pr.cycle_id = r.cycle_id) AS peer_avg"
                       " FROM performance_reviews r JOIN employees e ON e.id = r.employee_id JOIN departments d ON d.id = e.department_id"
                       " WHERE r.cycle_id = :c AND r.review_type = 'MANAGER' ORDER BY r.rating DESC, r.increment_recommendation DESC LIMIT 20", c=cid)
    return {"cycles": cycles, "cycle_id": cid, "rating_distribution": dist, "by_department": by_dept, "okr_progress": okr, "top_performers": top}


@router.post("/performance/cycles")
async def create_cycle(body: CycleIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    if body.end_date <= body.start_date:
        raise HTTPException(400, "End date must be after start date")
    return await db.one("INSERT INTO okr_cycles (name, start_date, end_date, status) VALUES (:n, :s, :e, 'PLANNED') RETURNING *",
                        n=body.name, s=body.start_date, e=body.end_date)


@router.patch("/performance/cycles/{cycle_id}")
async def set_cycle_status(cycle_id: int, body: CycleStatusIn, request: Request, p: Principal = Depends(current_principal),
                           db: DB = Depends(get_db)):
    """PLANNED -> ACTIVE (closes the currently ACTIVE cycle) or ACTIVE -> CLOSED. Exactly one cycle is ever ACTIVE."""
    await db.exec("LOCK TABLE okr_cycles IN SHARE ROW EXCLUSIVE MODE")  # serialises concurrent transitions
    cur = await db.one("SELECT * FROM okr_cycles WHERE id = :i", i=cycle_id)
    if not cur:
        raise HTTPException(404, "Cycle not found")
    need = "PLANNED" if body.status == "ACTIVE" else "ACTIVE"
    if cur["status"] != need:
        verb = "a PLANNED cycle can be activated" if need == "PLANNED" else "an ACTIVE cycle can be closed"
        raise HTTPException(409, f"Only {verb} (this one is {cur['status']})")
    closed = []
    if body.status == "ACTIVE":
        closed = await db.all("UPDATE okr_cycles SET status = 'CLOSED' WHERE status = 'ACTIVE' RETURNING id, name")
    row = await db.one("UPDATE okr_cycles SET status = :s WHERE id = :i RETURNING *", s=body.status, i=cycle_id)
    await audit(db, p, "OKR_CYCLE_ACTIVATED" if body.status == "ACTIVE" else "OKR_CYCLE_CLOSED", "okr_cycles", cycle_id,
                {"name": cur["name"], "from": cur["status"], "to": body.status, "closed": closed}, client_ip(request))
    return {"cycle": row, "closed": closed}


# ---------------- expenses ----------------
@router.get("/expenses")
async def expenses(status: str = "PENDING_FINANCE", db: DB = Depends(get_db)):
    rows = await db.all("SELECT x.*, e.full_name, e.emp_code, d.name AS department,"
                        " (SELECT count(*) FROM expense_claims y WHERE y.receipt_hash = x.receipt_hash AND y.id <> x.id) AS duplicates"
                        " FROM expense_claims x JOIN employees e ON e.id = x.employee_id JOIN departments d ON d.id = e.department_id"
                        " WHERE (:s = 'ALL' OR x.status = :s) ORDER BY x.created_at DESC LIMIT 200", s=status)
    by_cat = await db.all("SELECT category, status, count(*) AS n, sum(amount) AS total FROM expense_claims GROUP BY category, status")
    return {"items": rows, "by_category": by_cat}


@router.post("/expenses/{exp_id}/decision")
async def expense_decision(exp_id: int, body: Decision, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await services.decide_expense(db, p, exp_id, body.approve, "FINANCE", body.comment)


# ---------------- assets ----------------
@router.get("/assets")
async def assets(q: str = "", asset_type: str | None = None, status: str | None = None, page: int = Query(1, ge=1),
                 size: int = Query(50, ge=1, le=200), db: DB = Depends(get_db)):
    w = ("WHERE (:q = '' OR a.asset_tag ILIKE '%' || :q || '%' OR a.serial_number ILIKE '%' || :q || '%' OR e.full_name ILIKE '%' || :q || '%')"
         " AND (:t = '' OR a.asset_type = :t) AND (:s = '' OR a.status = :s)")
    base = (" FROM it_assets a LEFT JOIN asset_assignments s ON s.asset_id = a.id AND s.returned_at IS NULL"
            " LEFT JOIN employees e ON e.id = s.employee_id ")
    params = {"q": q, "t": asset_type or "", "s": status or ""}
    total = await db.val("SELECT count(*)" + base + w, **params)
    rows = await db.all("SELECT a.*, e.full_name AS assigned_to, e.emp_code, s.assigned_at" + base + w + " ORDER BY a.asset_tag LIMIT :l OFFSET :o",
                        **params, l=size, o=(page - 1) * size)
    stats = await db.all("SELECT asset_type, status, count(*) AS n FROM it_assets GROUP BY 1, 2")
    expiring = await db.val("SELECT count(*) FROM it_assets WHERE warranty_until BETWEEN current_date AND current_date + 90")
    return {"items": rows, "total": total, "stats": stats, "warranty_expiring_90d": expiring}


@router.get("/assets/{asset_id}/history")
async def asset_history(asset_id: int, db: DB = Depends(get_db)):
    return await db.all("SELECT s.*, e.full_name, e.emp_code FROM asset_assignments s JOIN employees e ON e.id = s.employee_id"
                        " WHERE s.asset_id = :a ORDER BY s.assigned_at DESC", a=asset_id)


@router.post("/assets")
async def create_asset(body: AssetIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    if await db.val("SELECT count(*) FROM it_assets WHERE serial_number = :s", s=body.serial_number):
        raise HTTPException(409, "An asset with this serial number is already registered")
    n = await db.val("SELECT nextval(pg_get_serial_sequence('it_assets', 'id'))")
    return await db.one("INSERT INTO it_assets (id, asset_tag, asset_type, brand, model, serial_number, purchase_date, purchase_cost, warranty_until)"
                        " VALUES (:id, :tag, :t, :b, :m, :s, :pd, :c, :w) RETURNING *", id=n, tag=f"CGS-{body.asset_type[:3]}-{n:05d}", t=body.asset_type,
                        b=body.brand, m=body.model, s=body.serial_number, pd=body.purchase_date, c=body.purchase_cost, w=body.warranty_until)


@router.post("/assets/{asset_id}/assign")
async def assign_asset(asset_id: int, body: AssignIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    a = await db.one("SELECT * FROM it_assets WHERE id = :i FOR UPDATE", i=asset_id)
    if not a or a["status"] != "AVAILABLE":
        raise HTTPException(409, "Asset is not available")
    await db.exec("INSERT INTO asset_assignments (asset_id, employee_id) VALUES (:a, :e)", a=asset_id, e=body.employee_id)
    await db.exec("UPDATE it_assets SET status = 'ASSIGNED' WHERE id = :i", i=asset_id)
    await notify(db, body.employee_id, "IT asset assigned", f"{a['brand']} {a['model']} ({a['asset_tag']}) is assigned to you.", "ASSET", "/assets")
    return {"ok": True}


@router.post("/assets/{asset_id}/status")
async def asset_status(asset_id: int, body: AssetStatusIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    await db.exec("UPDATE asset_assignments SET returned_at = now(), condition_in = :c WHERE asset_id = :a AND returned_at IS NULL",
                  a=asset_id, c=body.condition_in or "GOOD")
    row = await db.one("UPDATE it_assets SET status = :s, repair_status = :r WHERE id = :i RETURNING *", s=body.status, r=body.repair_status, i=asset_id)
    if not row:
        raise HTTPException(404, "Asset not found")
    return row


# ---------------- helpdesk ----------------
@router.get("/helpdesk")
async def helpdesk(status: str = "ACTIVE", team: str | None = None, db: DB = Depends(get_db)):
    rows = await db.all(
        "SELECT t.*, e.full_name AS requester, e.emp_code, a.full_name AS assignee_name,"
        " (t.sla_due_at < now() AND t.status IN ('OPEN','IN_PROGRESS','WAITING')) AS sla_breached"
        " FROM helpdesk_tickets t JOIN employees e ON e.id = t.employee_id LEFT JOIN employees a ON a.id = t.assignee_id"
        " WHERE (:s = 'ALL' OR (:s = 'ACTIVE' AND t.status IN ('OPEN','IN_PROGRESS','WAITING')) OR t.status = :s)"
        " AND (:team = '' OR t.team = :team) ORDER BY t.sla_due_at LIMIT 200", s=status, team=team or "")
    stats = await db.one("SELECT count(*) FILTER (WHERE status IN ('OPEN','IN_PROGRESS','WAITING')) AS active,"
                         " count(*) FILTER (WHERE status IN ('OPEN','IN_PROGRESS','WAITING') AND sla_due_at < now()) AS breached,"
                         " round(avg(extract(epoch FROM resolved_at - created_at) / 3600) FILTER (WHERE resolved_at IS NOT NULL), 1) AS avg_resolution_hours,"
                         " round(100.0 * count(*) FILTER (WHERE resolved_at <= sla_due_at) / nullif(count(*) FILTER (WHERE resolved_at IS NOT NULL), 0), 1) AS sla_met_pct"
                         " FROM helpdesk_tickets")
    agents = await db.all("SELECT e.id, e.full_name, d.code AS team FROM employees e JOIN departments d ON d.id = e.department_id"
                          " WHERE d.code IN ('ITS','HR') AND e.status = 'ACTIVE' ORDER BY d.code, e.full_name")
    return {"items": rows, "stats": stats, "agents": agents}


@router.get("/helpdesk/{ticket_id}")
async def ticket(ticket_id: int, db: DB = Depends(get_db)):
    t = await db.one("SELECT t.*, e.full_name AS requester, e.emp_code, a.full_name AS assignee_name FROM helpdesk_tickets t"
                     " JOIN employees e ON e.id = t.employee_id LEFT JOIN employees a ON a.id = t.assignee_id WHERE t.id = :i", i=ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    t["thread"] = await db.all("SELECT c.*, e.full_name AS author FROM ticket_comments c JOIN employees e ON e.id = c.author_id"
                               " WHERE c.ticket_id = :i ORDER BY c.created_at", i=ticket_id)
    return t


@router.patch("/helpdesk/{ticket_id}")
async def update_ticket(ticket_id: int, body: TicketPatch, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    data = body.model_dump(exclude_none=True)
    if not data:
        return {"ok": True}
    if "category" in data:
        data["team"] = "HR" if data["category"].startswith("HR") else "IT"
    sets = ", ".join(f"{k} = :{k}" for k in data)
    if data.get("status") in ("RESOLVED", "CLOSED"):
        sets += ", resolved_at = coalesce(resolved_at, now())"
    row = await db.one(f"UPDATE helpdesk_tickets SET {sets} WHERE id = :id RETURNING *", **data, id=ticket_id)
    if not row:
        raise HTTPException(404, "Ticket not found")
    if "status" in data:
        await notify(db, row["employee_id"], f"{row['ticket_no']} is {data['status'].replace('_', ' ').lower()}", row["subject"], "HELPDESK", "/helpdesk")
    return row


@router.post("/helpdesk/{ticket_id}/comments")
async def admin_comment(ticket_id: int, body: CommentIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    t = await db.one("SELECT employee_id, ticket_no FROM helpdesk_tickets WHERE id = :i", i=ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    row = await db.one("INSERT INTO ticket_comments (ticket_id, author_id, body, is_internal) VALUES (:t, :a, :b, :i) RETURNING *",
                       t=ticket_id, a=p.employee_id, b=body.body, i=body.is_internal)
    if not body.is_internal:
        await notify(db, t["employee_id"], f"Reply on {t['ticket_no']}", body.body[:140], "HELPDESK", "/helpdesk")
    return row


# ---------------- LMS ----------------
@router.get("/lms")
async def lms(db: DB = Depends(get_db)):
    courses = await db.all("SELECT c.*, count(en.id) AS enrolled, count(en.id) FILTER (WHERE en.status = 'COMPLETED') AS completed,"
                           " round(avg(en.progress), 1) AS avg_progress FROM lms_courses c LEFT JOIN lms_enrollments en ON en.course_id = c.id"
                           " GROUP BY c.id ORDER BY c.track, c.level")
    by_track = await db.all("SELECT c.track, count(en.id) AS enrolled, count(en.id) FILTER (WHERE en.status = 'COMPLETED') AS completed"
                            " FROM lms_courses c LEFT JOIN lms_enrollments en ON en.course_id = c.id GROUP BY c.track ORDER BY c.track")
    posh = await db.one("SELECT count(*) FILTER (WHERE en.status = 'COMPLETED') AS done, count(*) AS total FROM lms_enrollments en"
                        " JOIN lms_courses c ON c.id = en.course_id WHERE c.code = 'POSH-001'")
    return {"courses": courses, "by_track": by_track, "posh_compliance": posh}


@router.post("/lms/courses")
async def create_course(body: CourseIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    row = await db.one("INSERT INTO lms_courses (code, title, track, level, duration_hours, description, skills, mandatory)"
                       " VALUES (:c, :t, :tr, :l, :d, :de, :s, :m) ON CONFLICT (code) DO NOTHING RETURNING *", c=body.code, t=body.title,
                       tr=body.track, l=body.level, d=body.duration_hours, de=body.description, s=body.skills, m=body.mandatory)
    if not row:
        raise HTTPException(409, f"Course code {body.code} already exists")
    return row


@router.post("/lms/courses/{course_id}/assign")
async def assign_course(course_id: int, body: AssignCourse, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    title = await db.val("SELECT title FROM lms_courses WHERE id = :c", c=course_id)
    if not title:
        raise HTTPException(404, "Course not found")
    ids = [r["employee_id"] for r in await db.all(
        "INSERT INTO lms_enrollments (course_id, employee_id) SELECT :c, id FROM employees WHERE status = 'ACTIVE'"
        " AND (CAST(:d AS int) IS NULL OR department_id = :d) ON CONFLICT DO NOTHING RETURNING employee_id", c=course_id, d=body.department_id)]
    if ids:  # notify only the newly enrolled employees (persisted + live)
        await db.exec("INSERT INTO notifications (employee_id, title, body, kind, link) SELECT unnest(CAST(:ids AS bigint[])),"
                      " 'New learning assignment', :b, 'LMS', '/learning'", ids=ids, b=f"You have been enrolled in {title}.")
        for i in ids[:200]:
            await publish(db, f"employee:{i}", "notification", {"title": "New learning assignment", "body": f"You have been enrolled in {title}.", "link": "/learning"})
    return {"enrolled": len(ids)}


# ---------------- policies (RAG) ----------------
@router.get("/policies")
async def policies(db: DB = Depends(get_db)):
    return await db.all("SELECT p.id, p.code, p.title, p.category, p.version, p.effective_from, p.updated_at, count(c.id) AS chunks,"
                        " max(c.embedding_model) AS embedding_model FROM hr_policies p LEFT JOIN policy_chunks c ON c.policy_id = p.id"
                        " GROUP BY p.id ORDER BY p.title")


@router.get("/policies/{policy_id}")
async def policy(policy_id: int, db: DB = Depends(get_db)):
    row = await db.one("SELECT * FROM hr_policies WHERE id = :i", i=policy_id)
    if not row:
        raise HTTPException(404, "Policy not found")
    row["chunks"] = await db.all("SELECT chunk_index, section, content, embedding_model FROM policy_chunks WHERE policy_id = :i ORDER BY chunk_index", i=policy_id)
    return row


@router.post("/policies")
async def upsert_policy(body: PolicyIn, request: Request, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    row = await db.one("INSERT INTO hr_policies (code, title, category, version, content, effective_from) VALUES (:c, :t, :ca, :v, :co, current_date)"
                       " ON CONFLICT (code) DO UPDATE SET title = EXCLUDED.title, category = EXCLUDED.category, version = EXCLUDED.version,"
                       " content = EXCLUDED.content, updated_at = now() RETURNING id", c=body.code, t=body.title, ca=body.category, v=body.version, co=body.content)
    res = await rag.reindex_policy(db, row["id"])
    await audit(db, p, "POLICY_UPSERTED", "hr_policies", row["id"], {"code": body.code, "version": body.version}, client_ip(request))
    await publish(db, "all", "notification", {"title": "HR policy updated", "body": f"{body.title} v{body.version} is now live."})
    return res


@router.post("/policies/{policy_id}/reembed")
async def reembed(policy_id: int, db: DB = Depends(get_db)):
    return await rag.reindex_policy(db, policy_id)


@router.post("/policies-reembed-all")
async def reembed_all(db: DB = Depends(get_db)):
    return [await rag.reindex_policy(db, r["id"]) for r in await db.all("SELECT id FROM hr_policies ORDER BY id")]

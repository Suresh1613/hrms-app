"""/api/v1/team/* — TEAM_LEAD (and HR/Super Admin) view of the reporting subtree. RLS limits rows to the team."""
from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from ..core import services
from ..core.common import today_ist, week_start
from ..core.db import DB
from ..core.security import Principal, get_db, require_roles

router = APIRouter(prefix="/api/v1/team", tags=["team"])
lead = require_roles("TEAM_LEAD", "HR_MANAGER", "SUPER_ADMIN")


class Decision(BaseModel):
    approve: bool
    comment: str | None = Field(default=None, max_length=500)


class RosterDay(BaseModel):
    day_of_week: int = Field(ge=0, le=4)
    mode: str = Field(pattern="^(OFFICE|WFH)$")


class TeamRoster(BaseModel):
    week_start: date
    days: list[RosterDay] = Field(min_length=1, max_length=5)


class ManagerReview(BaseModel):
    employee_id: int
    rating: float = Field(ge=1, le=5)
    strengths: str = Field(max_length=2000)
    improvements: str = Field(max_length=2000)
    increment_recommendation: float | None = Field(default=None, ge=0, le=40)


TEAM_IDS = "(SELECT unnest(app_team_ids()) EXCEPT SELECT app_employee_id())"


async def _ensure_team(db: DB, emp_id: int) -> None:
    if not await db.val(f"SELECT :e IN {TEAM_IDS}", e=emp_id):
        raise HTTPException(403, "Not in your reporting team")


@router.get("/members")
async def members(p: Principal = Depends(lead), db: DB = Depends(get_db)):
    return await db.all(
        f"SELECT v.*, a.check_in, a.check_out, a.work_mode AS today_mode, a.status AS today_status, a.is_late,"
        " (v.manager_id = :me) AS direct FROM v_team_members v"
        " LEFT JOIN attendance_logs a ON a.employee_id = v.id AND a.work_date = :d ORDER BY direct DESC, v.full_name",
        me=p.employee_id, d=today_ist())


@router.get("/approvals")
async def approvals(p: Principal = Depends(lead), db: DB = Depends(get_db)):
    """Direct reports only for approvals (indirect go to their own lead)."""
    leaves = await db.all("SELECT l.*, e.full_name, e.emp_code FROM leave_requests l JOIN employees e ON e.id = l.employee_id"
                          " WHERE l.status = 'PENDING_TL' AND e.manager_id = :me ORDER BY l.start_date", me=p.employee_id)
    expenses = await db.all("SELECT x.*, e.full_name, e.emp_code FROM expense_claims x JOIN employees e ON e.id = x.employee_id"
                            " WHERE x.status = 'PENDING_TL' AND e.manager_id = :me ORDER BY x.created_at", me=p.employee_id)
    regs = await db.all("SELECT a.id, a.employee_id, a.work_date, a.check_in, a.check_out, a.requested_check_in, a.requested_check_out,"
                        " a.regularization_reason, e.full_name, e.emp_code FROM attendance_logs a JOIN employees e ON e.id = a.employee_id"
                        " WHERE a.regularization_status = 'PENDING' AND e.manager_id = :me ORDER BY a.work_date", me=p.employee_id)
    # attendance_* = what the attendance log recorded that day (evidence), null when nothing was punched
    comp_offs = await db.all("SELECT c.*, e.full_name, e.emp_code, a.check_in AS attendance_check_in, a.check_out AS attendance_check_out"
                             " FROM comp_off_requests c JOIN employees e ON e.id = c.employee_id"
                             " LEFT JOIN attendance_logs a ON a.employee_id = c.employee_id AND a.work_date = c.work_date"
                             " WHERE c.status = 'PENDING_TL' AND e.manager_id = :me ORDER BY c.work_date", me=p.employee_id)
    return {"leaves": leaves, "expenses": expenses, "regularizations": regs, "comp_offs": comp_offs,
            "total": len(leaves) + len(expenses) + len(regs) + len(comp_offs)}


@router.post("/leaves/{leave_id}/decision")
async def leave_decision(leave_id: int, body: Decision, p: Principal = Depends(lead), db: DB = Depends(get_db)):
    emp = await db.val("SELECT employee_id FROM leave_requests WHERE id = :i", i=leave_id)
    if emp is None:
        raise HTTPException(404, "Leave request not found")
    await _ensure_team(db, emp)
    return await services.decide_leave(db, p, leave_id, body.approve, body.comment, "TL")


@router.post("/expenses/{exp_id}/decision")
async def expense_decision(exp_id: int, body: Decision, p: Principal = Depends(lead), db: DB = Depends(get_db)):
    emp = await db.val("SELECT employee_id FROM expense_claims WHERE id = :i", i=exp_id)
    if emp is None:
        raise HTTPException(404, "Expense not found")
    await _ensure_team(db, emp)
    return await services.decide_expense(db, p, exp_id, body.approve, "TL", body.comment)


@router.post("/regularizations/{att_id}/decision")
async def reg_decision(att_id: int, body: Decision, p: Principal = Depends(lead), db: DB = Depends(get_db)):
    emp = await db.val("SELECT employee_id FROM attendance_logs WHERE id = :i", i=att_id)
    if emp is None:
        raise HTTPException(404, "Record not found")
    await _ensure_team(db, emp)
    return await services.decide_regularization(db, p, att_id, body.approve, body.comment)


@router.post("/comp-off/{req_id}/decision")
async def comp_off_decision(req_id: int, body: Decision, p: Principal = Depends(lead), db: DB = Depends(get_db)):
    emp = await db.val("SELECT employee_id FROM comp_off_requests WHERE id = :i", i=req_id)
    if emp is None:
        raise HTTPException(404, "Comp-Off request not found")
    await _ensure_team(db, emp)
    return await services.decide_comp_off(db, p, req_id, body.approve, body.comment)


@router.get("/roster")
async def team_roster(week: date | None = None, p: Principal = Depends(lead), db: DB = Depends(get_db)):
    ws = week_start(week or today_ist())
    rows = await db.all("SELECT v.id, v.full_name, v.work_mode, r.day_of_week, r.mode, r.desk_code FROM v_team_members v"
                        " LEFT JOIN hybrid_rosters r ON r.employee_id = v.id AND r.week_start = :w WHERE v.manager_id = :me"
                        " ORDER BY v.full_name, r.day_of_week", w=ws, me=p.employee_id)
    people: dict[int, dict] = {}
    for r in rows:
        person = people.setdefault(r["id"], {"id": r["id"], "full_name": r["full_name"], "work_mode": r["work_mode"],
                                             "days": ["WFH" if r["work_mode"] == "WFH" else "OFFICE"] * 5})
        if r["day_of_week"] is not None:
            person["days"][r["day_of_week"]] = r["mode"]
    office_per_day = [sum(p_["days"][d] == "OFFICE" for p_ in people.values()) for d in range(5)]
    return {"week_start": ws, "members": list(people.values()), "office_per_day": office_per_day}


@router.put("/roster/{employee_id}")
async def set_member_roster(employee_id: int, body: TeamRoster, p: Principal = Depends(lead), db: DB = Depends(get_db)):
    await _ensure_team(db, employee_id)
    return await services.update_roster(db, p, body.model_dump(mode="json"), employee_id=employee_id)


@router.get("/attendance")
async def team_attendance(days: int = Query(30, ge=7, le=90), p: Principal = Depends(lead), db: DB = Depends(get_db)):
    since = today_ist() - timedelta(days=days)
    daily = await db.all(
        f"SELECT work_date, count(*) FILTER (WHERE status IN ('PRESENT','HALF_DAY')) AS present,"
        " count(*) FILTER (WHERE work_mode = 'WFH' AND status = 'PRESENT') AS wfh, count(*) FILTER (WHERE work_mode = 'OFFICE' AND status = 'PRESENT') AS office,"
        " count(*) FILTER (WHERE is_late) AS late, count(*) FILTER (WHERE status = 'ON_LEAVE') AS on_leave"
        f" FROM attendance_logs WHERE employee_id IN {TEAM_IDS} AND work_date >= :s GROUP BY work_date ORDER BY work_date", s=since)
    per_person = await db.all(
        f"SELECT e.id, e.full_name, count(*) FILTER (WHERE a.is_late) AS late_days, round(sum(a.overtime_minutes) / 60.0, 1) AS overtime_hours,"
        " round(avg(a.worked_minutes) FILTER (WHERE a.worked_minutes > 0) / 60.0, 1) AS avg_hours"
        f" FROM employees e LEFT JOIN attendance_logs a ON a.employee_id = e.id AND a.work_date >= :s WHERE e.id IN {TEAM_IDS}"
        " GROUP BY e.id, e.full_name ORDER BY overtime_hours DESC NULLS LAST", s=since)
    return {"daily": daily, "people": per_person}


@router.get("/burnout")
async def team_burnout(p: Principal = Depends(lead), db: DB = Depends(get_db)):
    from .ai import burnout_score
    ids = [r["id"] for r in await db.all(f"SELECT id FROM employees WHERE id IN {TEAM_IDS} AND status = 'ACTIVE'")]
    out = []
    for i in ids:
        s = await burnout_score(db, i)
        if s["score"] >= 40:
            name = await db.val("SELECT full_name FROM employees WHERE id = :i", i=i)
            out.append({"employee_id": i, "full_name": name, **s})
    return sorted(out, key=lambda r: -r["score"])


@router.get("/okrs")
async def team_okrs(p: Principal = Depends(lead), db: DB = Depends(get_db)):
    return await db.all(
        f"SELECT e.id, e.full_name, e.designation, round(sum(o.progress * o.weight) / nullif(sum(o.weight), 0), 1) AS weighted_progress,"
        " count(o.id) AS okr_count, count(o.id) FILTER (WHERE o.status IN ('AT_RISK','OFF_TRACK')) AS at_risk,"
        " (SELECT rating FROM performance_reviews r WHERE r.employee_id = e.id AND r.review_type = 'MANAGER' ORDER BY cycle_id DESC LIMIT 1) AS last_rating"
        " FROM employees e LEFT JOIN okrs o ON o.employee_id = e.id AND o.cycle_id = (SELECT id FROM okr_cycles WHERE status = 'ACTIVE' LIMIT 1)"
        f" WHERE e.id IN {TEAM_IDS} AND e.manager_id = :me GROUP BY e.id ORDER BY weighted_progress NULLS LAST", me=p.employee_id)


@router.post("/reviews")
async def manager_review(body: ManagerReview, p: Principal = Depends(lead), db: DB = Depends(get_db)):
    await _ensure_team(db, body.employee_id)
    cid = await db.val("SELECT id FROM okr_cycles WHERE status = 'ACTIVE' ORDER BY start_date DESC LIMIT 1")
    rec = body.increment_recommendation if body.increment_recommendation is not None else round(max(0, (body.rating - 2.5) * 4), 1)
    return await db.one(
        "INSERT INTO performance_reviews (cycle_id, employee_id, reviewer_id, review_type, rating, strengths, improvements, increment_recommendation)"
        " VALUES (:c, :e, :r, 'MANAGER', :ra, :s, :i, :inc) ON CONFLICT (cycle_id, employee_id, reviewer_id, review_type)"
        " DO UPDATE SET rating = EXCLUDED.rating, strengths = EXCLUDED.strengths, improvements = EXCLUDED.improvements,"
        " increment_recommendation = EXCLUDED.increment_recommendation RETURNING *",
        c=cid, e=body.employee_id, r=p.employee_id, ra=body.rating, s=body.strengths, i=body.improvements, inc=rec)

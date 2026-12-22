"""/api/v1/ai/* — Copilot chat (+confirm), daily brief, career coach, wellness/burnout, payslip explainer, policy RAG."""
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from ..core import agent, ai, rag, services
from ..core import payroll as pe
from ..core.common import AI_LIMIT, limiter, now_ist, today_ist, week_start
from ..core.db import DB
from ..core.security import Principal, current_principal, get_db
from .leaves_payroll import _decl, _struct, fiscal_year

router = APIRouter(prefix="/api/v1/ai", tags=["ai"])

NAV = {"dashboard": "/", "attendance": "/attendance", "leaves": "/leaves", "payslips": "/payroll", "payroll": "/payroll",
       "directory": "/directory", "org chart": "/directory?view=org", "performance": "/performance", "okrs": "/performance",
       "expenses": "/expenses", "assets": "/assets", "helpdesk": "/helpdesk", "tickets": "/helpdesk", "learning": "/learning",
       "lms": "/learning", "team": "/team", "approvals": "/team", "career": "/career", "wellness": "/wellness", "profile": "/profile",
       "security": "/profile"}


async def _execute_roster(db: DB, p: Principal, a: dict) -> dict:
    return await services.update_roster(db, p, a)


EXECUTORS: dict[str, agent.Executor] = {
    "apply_leave": services.apply_leave, "regularize_attendance": services.regularize, "submit_expense": services.submit_expense,
    "file_helpdesk_ticket": services.create_ticket, "update_hybrid_schedule": _execute_roster,
}


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    history: list[dict] = Field(default_factory=list, max_length=20)


class AskIn(BaseModel):
    question: str = Field(min_length=3, max_length=1000)


class ExplainIn(BaseModel):
    payslip_id: int


async def user_context(db: DB, p: Principal) -> str:
    me = await db.one("SELECT e.full_name, e.emp_code, e.designation, e.work_mode, e.location, d.name AS department, m.full_name AS manager"
                      " FROM employees e JOIN departments d ON d.id = e.department_id LEFT JOIN employees m ON m.id = e.manager_id"
                      " WHERE e.id = :e", e=p.employee_id)
    bal = await db.all("SELECT leave_type, available FROM v_my_leave_balances WHERE employee_id = :e AND year = :y", e=p.employee_id, y=today_ist().year)
    att = await db.one("SELECT check_in, check_out, work_mode FROM attendance_logs WHERE employee_id = :e AND work_date = :d", e=p.employee_id, d=today_ist())
    slip = await db.one("SELECT period_month, net_pay, tds FROM v_my_payslips WHERE employee_id = :e ORDER BY period_month DESC LIMIT 1", e=p.employee_id)
    return (f"Name: {me['full_name']} ({me['emp_code']}), {me['designation']}, {me['department']}, role {p.role}, work mode {me['work_mode']}, "
            f"{me['location']}, manager {me['manager']}.\nLeave available: " + ", ".join(f"{b['leave_type']}={float(b['available']):g}" for b in bal) +
            f"\nToday attendance: {'checked in ' + att['check_in'].astimezone(now_ist().tzinfo).strftime('%H:%M') + ' ' + att['work_mode'] if att and att['check_in'] else 'not checked in'}."
            + (f"\nLatest payslip {slip['period_month']:%b %Y}: net ₹{float(slip['net_pay']):,.0f}, TDS ₹{float(slip['tds']):,.0f}." if slip else ""))


@router.get("/status")
async def status(_: Principal = Depends(current_principal)):
    return ai.status()


@router.post("/chat")
@limiter.limit(AI_LIMIT)
async def chat(request: Request, body: ChatIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    ctx = await user_context(db, p)
    return await agent.collect(agent.chat_events(db, p, "employee", body.message, body.history, agent.EMPLOYEE_TOOLS, ctx, NAV))


@router.post("/actions/{action_id}/confirm")
async def confirm(action_id: int, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await agent.confirm_action(db, p, action_id, EXECUTORS)


@router.post("/actions/{action_id}/cancel")
async def cancel(action_id: int, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await agent.cancel_action(db, p, action_id)


@router.post("/policy")
@limiter.limit(AI_LIMIT)
async def policy(request: Request, body: AskIn, db: DB = Depends(get_db)):
    return await rag.answer(db, body.question)


@router.get("/daily-brief")
@limiter.limit(AI_LIMIT)
async def daily_brief(request: Request, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    t = today_ist()
    plan = await db.one("SELECT mode, desk_code FROM hybrid_rosters WHERE employee_id = :e AND week_start = :w AND day_of_week = :d",
                        e=p.employee_id, w=week_start(t), d=t.weekday()) if t.weekday() < 5 else None
    att = await db.one("SELECT check_in, check_out, work_mode, is_late FROM attendance_logs WHERE employee_id = :e AND work_date = :d", e=p.employee_id, d=t)
    bal = await db.all("SELECT leave_type, name, available FROM v_my_leave_balances WHERE employee_id = :e AND year = :y", e=p.employee_id, y=t.year)
    okr_due = await db.all("SELECT objective, progress, status, due_date FROM okrs WHERE employee_id = :e AND status <> 'DONE'"
                           " AND due_date <= :d ORDER BY progress LIMIT 3", e=p.employee_id, d=t + timedelta(days=30))
    lms = await db.all("SELECT c.title, en.progress, c.mandatory FROM lms_enrollments en JOIN lms_courses c ON c.id = en.course_id"
                       " WHERE en.employee_id = :e AND en.status <> 'COMPLETED' ORDER BY c.mandatory DESC, en.progress DESC LIMIT 3", e=p.employee_id)
    pending = None
    if p.role in ("TEAM_LEAD", "HR_MANAGER", "SUPER_ADMIN"):
        pending = await db.one(
            "SELECT (SELECT count(*) FROM leave_requests l JOIN employees e ON e.id = l.employee_id WHERE l.status = 'PENDING_TL' AND e.manager_id = :me) AS leaves,"
            " (SELECT count(*) FROM expense_claims x JOIN employees e ON e.id = x.employee_id WHERE x.status = 'PENDING_TL' AND e.manager_id = :me) AS expenses,"
            " (SELECT count(*) FROM attendance_logs a JOIN employees e ON e.id = a.employee_id WHERE a.regularization_status = 'PENDING' AND e.manager_id = :me) AS regularizations,"
            " (SELECT count(*) FROM comp_off_requests c JOIN employees e ON e.id = c.employee_id WHERE c.status = 'PENDING_TL' AND e.manager_id = :me) AS comp_offs",
            me=p.employee_id)
    holiday = await db.one("SELECT holiday_date, name, type FROM holidays WHERE holiday_date >= :d ORDER BY holiday_date LIMIT 1", d=t)
    first = await db.val("SELECT first_name FROM employees WHERE id = :e", e=p.employee_id)
    mode = plan["mode"] if plan else (att["work_mode"] if att else "OFFICE")
    data = {"date": t, "greeting_name": first, "planned_mode": mode, "desk_code": plan["desk_code"] if plan else None,
            "attendance": att, "leave_balances": bal, "okrs_due": okr_due, "learning": lms, "pending_approvals": pending,
            "next_holiday": holiday}
    lines = [f"Good morning, {first}! Today ({t:%A, %d %b}) you're planned for **{'Office' if mode == 'OFFICE' else 'WFH'}**"
             + (f" at desk {plan['desk_code']}" if plan and plan["desk_code"] else "") + ". Shift 10:00 AM - 7:00 PM IST (grace till 10:15)."]
    if not att:
        lines.append("You haven't checked in yet.")
    if pending and sum(pending.values()):
        lines.append(f"You have {pending['leaves']} leave, {pending['expenses']} expense, {pending['regularizations']} regularization"
                     f" and {pending['comp_offs']} comp-off approvals waiting.")
    if okr_due:
        lines.append(f"Focus OKR: \"{okr_due[0]['objective']}\" is at {float(okr_due[0]['progress']):.0f}%.")
    if lms:
        lines.append(f"Learning: continue \"{lms[0]['title']}\" ({lms[0]['progress']}%)" + (" - mandatory." if lms[0]["mandatory"] else "."))
    if holiday:
        lines.append(f"Next holiday: {holiday['name']} on {holiday['holiday_date']:%d %b}.")
    text = await ai.generate(f"Write a crisp, friendly 3-4 sentence morning brief (markdown, no headings) from this data: {data}",
                             system="You are an HR copilot for an Indian IT company. Use IST and ₹.")
    return {**data, "brief": text or " ".join(lines), "ai_mode": "gemini" if text else "fallback"}


DESIGNATION_LADDER = {"L1": "L2", "L2": "L3", "L3": "L4", "L4": "L5", "L5": "L6", "L6": "L7", "L7": "L7"}
DEPT_SKILLS = {
    "Software Engineering": ["System Design", "Kubernetes", "TypeScript", "PostgreSQL", "Microservices", "Kafka", "Security"],
    "Cloud & DevOps": ["Kubernetes", "Terraform", "AWS", "Observability", "Security", "Python", "Azure"],
    "AI & Data Science": ["LLMs", "RAG", "MLOps", "PyTorch", "Python", "Spark", "Statistics"],
    "QA & Automation": ["Playwright", "API Testing", "CI/CD", "TypeScript", "Security", "Python"],
    "Product Management": ["SQL", "Analytics", "LLMs", "User Research", "Roadmapping"],
    "UI/UX Design": ["Design Systems", "Accessibility", "TypeScript", "React", "User Research"],
}


@router.get("/career-coach")
@limiter.limit(AI_LIMIT)
async def career_coach(request: Request, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    me = await db.one("SELECT e.full_name, e.designation, e.grade, e.skills, e.date_of_joining, d.name AS department FROM employees e"
                      " JOIN departments d ON d.id = e.department_id WHERE e.id = :e", e=p.employee_id)
    okr = await db.val("SELECT round(avg(progress), 1) FROM okrs WHERE employee_id = :e", e=p.employee_id)
    ratings = [float(r["rating"]) for r in await db.all("SELECT rating FROM performance_reviews WHERE employee_id = :e AND review_type = 'MANAGER'"
                                                         " ORDER BY cycle_id", e=p.employee_id)]
    done = await db.all("SELECT c.title, c.skills FROM lms_enrollments en JOIN lms_courses c ON c.id = en.course_id"
                        " WHERE en.employee_id = :e AND en.status = 'COMPLETED'", e=p.employee_id)
    have = {s.lower() for s in me["skills"]} | {s.lower() for c in done for s in c["skills"]}
    target_skills = DEPT_SKILLS.get(me["department"], ["Security", "LLMs", "Python"])
    missing = [s for s in target_skills if s.lower() not in have][:5]
    courses = await db.all("SELECT c.id, c.code, c.title, c.track, c.level, c.duration_hours, c.skills, en.status AS enrollment_status"
                           " FROM lms_courses c LEFT JOIN lms_enrollments en ON en.course_id = c.id AND en.employee_id = :e"
                           " WHERE c.skills && CAST(:m AS text[]) AND coalesce(en.status, '') <> 'COMPLETED' ORDER BY c.level LIMIT 4",
                           e=p.employee_id, m=missing or ["LLMs"])
    tenure = round((today_ist() - me["date_of_joining"]).days / 365.25, 1)
    avg_rating = round(sum(ratings) / len(ratings), 2) if ratings else None
    readiness = min(100, round((float(okr or 50) * 0.4) + ((avg_rating or 3) / 5 * 40) + min(tenure, 4) * 5))
    data = {"current": {"designation": me["designation"], "grade": me["grade"], "tenure_years": tenure},
            "next_level": {"grade": DESIGNATION_LADDER.get(me["grade"], me["grade"])}, "okr_avg_progress": okr,
            "ratings": ratings, "avg_rating": avg_rating, "skills": me["skills"], "completed_courses": [c["title"] for c in done],
            "missing_skills": missing, "recommended_courses": courses, "promotion_readiness": readiness}
    text = await ai.generate(f"Act as a career coach. Give a short, specific growth plan (markdown bullets, max 120 words) for: {data}",
                             system="You coach engineers at an Indian IT services and product company.")
    data["narrative"] = text or (
        f"You're {readiness}% ready for **{data['next_level']['grade']}**. Close the gap on {', '.join(missing[:3]) or 'leadership skills'} "
        f"via the recommended courses, keep OKR progress above 80%, and ask your Team Lead for a stretch project this quarter.")
    data["ai_mode"] = "gemini" if text else "fallback"
    return data


async def burnout_score(db: DB, emp_id: int) -> dict:
    s = await db.one(
        "SELECT coalesce(sum(overtime_minutes) FILTER (WHERE work_date >= current_date - 30), 0) / 60.0 AS ot30,"
        " count(*) FILTER (WHERE work_date >= current_date - 30 AND check_out::time > time '20:30') AS late_exits30,"
        " count(*) FILTER (WHERE work_date >= current_date - 30 AND status = 'PRESENT') AS present30,"
        " coalesce(avg(worked_minutes) FILTER (WHERE work_date >= current_date - 30 AND worked_minutes > 0), 0) / 60.0 AS avg_hours"
        " FROM attendance_logs WHERE employee_id = :e", e=emp_id)
    last_leave = await db.val("SELECT max(end_date) FROM leave_requests WHERE employee_id = :e AND status = 'APPROVED'", e=emp_id)
    tickets = await db.val("SELECT count(*) FROM helpdesk_tickets WHERE employee_id = :e AND created_at >= now() - interval '30 days'", e=emp_id)
    doj = await db.val("SELECT date_of_joining FROM employees WHERE id = :e", e=emp_id)
    gap = (today_ist() - (last_leave or doj)).days
    ot, late_exits, avg_h = float(s["ot30"]), int(s["late_exits30"]), float(s["avg_hours"])
    factors = []
    score = 0.0
    score += min(ot / 40, 1) * 35
    if ot > 20:
        factors.append(f"{ot:.0f} h overtime after 7 PM IST in 30 days (policy check-in above 20 h)")
    score += min(late_exits / 12, 1) * 20
    if late_exits >= 5:
        factors.append(f"{late_exits} check-outs after 8:30 PM IST")
    score += min(max(gap - 60, 0) / 90, 1) * 25
    if gap > 90:
        factors.append(f"{gap} days since your last approved leave")
    score += min(tickets / 6, 1) * 10
    if tickets >= 4:
        factors.append(f"{tickets} helpdesk tickets this month")
    score += min(max(avg_h - 9, 0) / 2, 1) * 10
    score = round(min(score, 100))
    band = "High" if score >= 65 else "Elevated" if score >= 40 else "Healthy"
    return {"score": score, "band": band, "factors": factors, "overtime_hours_30d": round(ot, 1), "late_exits_30d": late_exits,
            "days_since_leave": gap, "avg_hours": round(avg_h, 1)}


@router.get("/wellness")
@limiter.limit(AI_LIMIT)
async def wellness(request: Request, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    s = await burnout_score(db, p.employee_id)
    trend = await db.all("SELECT work_date, round(worked_minutes / 60.0, 1) AS hours, round(overtime_minutes / 60.0, 1) AS overtime"
                         " FROM attendance_logs WHERE employee_id = :e AND work_date >= current_date - 30 AND status = 'PRESENT' ORDER BY work_date",
                         e=p.employee_id)
    tips = await ai.generate(f"Give 3 short, kind, practical wellbeing tips (markdown bullets) for an employee with this private burnout profile: {s}. "
                             "Mention planning an Earned Leave or WFH day where relevant.", system="You are a supportive workplace wellbeing coach.")
    fallback = ["Block a 'no-meetings' focus slot and log off by 7:00 PM IST at least 3 days this week."]
    if s["days_since_leave"] > 60:
        fallback.append("It's been a while since a break - plan 2-3 days of Earned Leave in the next month.")
    if s["late_exits_30d"] >= 5:
        fallback.append("Ask your Team Lead to rebalance late-evening work or use a WFH day to cut commute fatigue.")
    fallback.append("Take a 10-minute walk between long calls; hydrate and stretch.")
    return {**s, "trend": trend, "tips": tips or "\n".join(f"- {t}" for t in fallback), "ai_mode": "gemini" if tips else "fallback",
            "private": True}


@router.post("/payslip-explainer")
@limiter.limit(AI_LIMIT)
async def payslip_explainer(request: Request, body: ExplainIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    slip = await db.one("SELECT p.* FROM payslips p JOIN payroll_runs r ON r.id = p.payroll_run_id WHERE p.id = :i AND p.employee_id = :e"
                        " AND r.status IN ('LOCKED','PUBLISHED')", i=body.payslip_id, e=p.employee_id)
    if not slip:
        raise HTTPException(404, "Payslip not found")
    st = await _struct(db, p.employee_id)
    _, decl = await _decl(db, p.employee_id, fiscal_year(today_ist()))
    cmp = pe.compare_regimes(st, decl)
    f = pe.inr
    lines = [
        f"**Gross {f(slip['gross'])}** = Basic {f(slip['basic'])} + HRA {f(slip['hra'])} + Special {f(slip['special_allowance'])}"
        f" + Bonus {f(slip['performance_bonus'])}" + (f" + Reimbursements {f(slip['reimbursements'])} (non-taxable)" if slip["reimbursements"] else "") + ".",
        f"**EPF {f(slip['epf_employee'])}** - 12% of Basic capped at the ₹15,000 wage ceiling; your employer adds another {f(slip['epf_employer'])} to your UAN.",
        f"**ESI {f(slip['esi_employee'])}** - " + ("0.75% because gross is ≤ ₹21,000." if slip["esi_employee"] else "not applicable (gross above ₹21,000)."),
        f"**Professional Tax {f(slip['professional_tax'])}** - Karnataka state slab.",
        f"**TDS {f(slip['tds'])}** - one-twelfth of projected annual tax under the {slip['tax_regime']} regime.",
        f"**Net pay {f(slip['net_pay'])}**. Gratuity provision this month: {f(slip['gratuity_accrual'])} (paid after 5 years).",
        f"Regime check: Old {f(cmp['old']['total_tax'])} vs New {f(cmp['new']['total_tax'])} per year - **{cmp['recommended']}** saves {f(cmp['annual_saving'])}.",
    ]
    text = await ai.generate(f"Explain this Indian payslip in plain English (markdown bullets, <180 words) and compare tax regimes. Payslip: {slip}. "
                             f"Regime comparison: {cmp}", system="You are a friendly Indian payroll expert. Use ₹ with Indian digit grouping.")
    return {"explanation": text or "\n".join(f"- {l}" for l in lines), "comparison": cmp, "payslip": slip, "ai_mode": "gemini" if text else "fallback"}

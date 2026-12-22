"""/api/v1/admin/ai/* — AI Command Center: attrition/flight risk, resume ranking, payroll anomalies,
read-only NL-to-SQL + chart spec, document/letter generator, helpdesk triage, admin Copilot."""
import json
import re

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from ..core import agent, ai, services, sqlguard
from ..core.audit import audit
from ..core.common import AI_LIMIT, client_ip, limiter, today_ist
from ..core.db import DB
from ..core.payroll import inr
from ..core.pdf import letter_pdf
from ..core.security import Principal, current_principal, get_db
from .admin_ats import create_requisition, schedule_interview, screen
from .admin_payroll import anomaly_scan

router = APIRouter(prefix="/api/v1/admin/ai", tags=["admin-ai"])

NAV = {"overview": "/", "command center": "/ai", "employees": "/employees", "org chart": "/employees?view=org", "attendance": "/attendance",
       "leaves": "/leaves", "payroll": "/payroll", "recruitment": "/recruitment", "ats": "/recruitment", "lifecycle": "/lifecycle",
       "onboarding": "/lifecycle", "offboarding": "/lifecycle", "performance": "/performance", "expenses": "/expenses", "assets": "/assets",
       "helpdesk": "/helpdesk", "learning": "/learning", "policies": "/policies", "audit": "/audit", "settings": "/settings",
       "analytics": "/ai?tab=sql", "attrition": "/ai?tab=attrition"}


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    history: list[dict] = Field(default_factory=list, max_length=20)


class SqlIn(BaseModel):
    question: str = Field(min_length=3, max_length=500)


class RankIn(BaseModel):
    requisition_id: int
    rescreen: bool = False


class RunRef(BaseModel):
    run_id: int


class DocIn(BaseModel):
    letter_type: str = Field(pattern="^(OFFER|APPOINTMENT|APPRAISAL|EXPERIENCE|POLICY_UPDATE)$")
    emp_code: str | None = Field(default=None, pattern=r"^CGS-\d{4}$")
    candidate_id: int | None = None
    notes: str | None = Field(default=None, max_length=1000)


class PdfIn(BaseModel):
    title: str = Field(max_length=120)
    recipient: str = Field(max_length=120)
    markdown: str = Field(max_length=20000)


# ---------------- attrition ----------------
def explain(f: dict) -> list[str]:
    out = []
    if float(f["overtime_hours_90d"]) > 40:
        out.append(f"{float(f['overtime_hours_90d']):.0f} h overtime in 90 days")
    if f["late_days_90d"] >= 8:
        out.append(f"{f['late_days_90d']} late marks in 90 days")
    if float(f["checkin_stddev_min"]) > 30:
        out.append(f"Irregular check-in pattern (σ {float(f['checkin_stddev_min']):.0f} min)")
    if 1.5 <= float(f["tenure_years"]) <= 3.5:
        out.append(f"Tenure {float(f['tenure_years']):g} yrs - peak market-mobility band")
    if f["days_since_last_leave"] and f["days_since_last_leave"] > 120:
        out.append(f"No leave for {f['days_since_last_leave']} days")
    if f["last_rating"] is not None and float(f["last_rating"]) < 3:
        out.append(f"Low last rating ({float(f['last_rating']):g})")
    if f["rating_trend"] and float(f["rating_trend"]) < 0:
        out.append("Declining appraisal trend")
    if float(f["comp_ratio"]) < 0.95:
        out.append(f"Pay {100 * (1 - float(f['comp_ratio'])):.0f}% below grade average")
    return out or ["No strong risk signals"]


def retention_actions(f: dict) -> list[str]:
    acts = []
    if float(f["comp_ratio"]) < 0.95:
        acts.append("Market correction: benchmark CTC to grade median in the next cycle")
    if float(f["overtime_hours_90d"]) > 40 or (f["days_since_last_leave"] or 0) > 120:
        acts.append("Workload rebalance + encourage 3-5 days of Earned Leave")
    if f["last_rating"] is not None and float(f["last_rating"]) < 3:
        acts.append("Structured 60-day growth plan with fortnightly 1:1s")
    if 1.5 <= float(f["tenure_years"]) <= 3.5:
        acts.append("Career conversation: stretch project or internal mobility")
    acts.append("Stay interview by Team Lead within 2 weeks")
    return acts


@router.get("/status")
async def status(_: Principal = Depends(current_principal)):
    return ai.status()


@router.get("/attrition")
async def attrition(band: str | None = None, department: str | None = None, q: str = "", db: DB = Depends(get_db)):
    rows = await db.all("SELECT * FROM mv_attrition_features WHERE (:b = '' OR risk_band = :b) AND (:d = '' OR department = :d)"
                        " AND (:q = '' OR full_name ILIKE '%' || :q || '%' OR emp_code ILIKE '%' || :q || '%')"
                        " ORDER BY risk_score DESC", b=band or "", d=department or "", q=q.strip())
    top = [{**r, "factors": explain(r), "actions": retention_actions(r)} for r in rows[:60]]
    by_dept = await db.all("SELECT department, round(avg(risk_score), 1) AS avg_risk, count(*) FILTER (WHERE risk_band IN ('High','Critical')) AS high_risk,"
                           " count(*) AS headcount FROM mv_attrition_features GROUP BY department ORDER BY avg_risk DESC")
    bands = await db.all("SELECT risk_band, count(*) AS n FROM mv_attrition_features GROUP BY risk_band")
    scatter = [{"emp_code": r["emp_code"], "tenure": float(r["tenure_years"]), "overtime": float(r["overtime_hours_90d"]),
                "risk": r["risk_score"], "band": r["risk_band"]} for r in rows]
    return {"employees": top, "total": len(rows), "by_department": by_dept, "bands": bands, "scatter": scatter,
            "model": "Explainable weighted scoring over overtime, attendance variance, tenure, leave gaps, appraisal trend and pay ratio"}


@router.post("/attrition/refresh")
async def refresh_attrition(db: DB = Depends(get_db)):
    await db.exec("REFRESH MATERIALIZED VIEW mv_attrition_features")
    return {"refreshed": True, "employees": await db.val("SELECT count(*) FROM mv_attrition_features")}


@router.get("/attrition/{emp_id}/plan")
@limiter.limit(AI_LIMIT)
async def retention_plan(request: Request, emp_id: int, db: DB = Depends(get_db)):
    f = await db.one("SELECT * FROM mv_attrition_features WHERE employee_id = :e", e=emp_id)
    if not f:
        raise HTTPException(404, "Employee not found")
    text = await ai.generate(f"Create a concise, respectful 30-60-90 day retention plan (markdown) for this employee's risk profile: "
                             f"{ {k: str(v) for k, v in f.items()} }. Factors: {explain(f)}.", system="You are an HR business partner in India.", pro=True)
    return {"employee": f, "factors": explain(f), "actions": retention_actions(f),
            "plan": text or "\n".join(f"- {a}" for a in retention_actions(f)), "ai_mode": "gemini" if text else "fallback"}


# ---------------- resume ranking & payroll anomalies ----------------
@router.post("/resume-rank")
@limiter.limit(AI_LIMIT)
async def resume_rank(request: Request, body: RankIn, db: DB = Depends(get_db)):
    req = await db.one("SELECT * FROM job_requisitions WHERE id = :i", i=body.requisition_id)
    if not req:
        raise HTTPException(404, "Requisition not found")
    cands = await db.all("SELECT * FROM candidates WHERE requisition_id = :r AND stage <> 'REJECTED'", r=body.requisition_id)
    ranked = []
    for c in cands:
        a = c["ai_analysis"] if c["ai_analysis"] and not body.rescreen else await screen(db, c, req)
        ranked.append({"id": c["id"], "full_name": c["full_name"], "stage": c["stage"], "experience_years": float(c["experience_years"]),
                       **{k: a.get(k) for k in ("fit_score", "matched_skills", "missing_skills", "green_flags", "red_flags", "recommendation", "summary")}})
    ranked.sort(key=lambda r: -(r["fit_score"] or 0))
    return {"requisition": req["title"], "candidates": ranked, "ai_mode": ai.mode()}


@router.post("/payroll-anomalies")
@limiter.limit(AI_LIMIT)
async def payroll_anomalies(request: Request, body: RunRef, db: DB = Depends(get_db)):
    return await anomaly_scan(body.run_id, db)


# ---------------- NL-to-SQL ----------------
TEMPLATES = [
    (r"headcount|employees? (by|per) department|how many employees", "SELECT department, headcount, wfh, hybrid, office FROM v_department_headcount ORDER BY headcount DESC"),
    (r"wfh|work from home|office.*(split|vs)|hybrid", "SELECT department, sum(wfh) AS wfh_days, sum(office) AS office_days FROM v_attendance_daily WHERE work_date >= current_date - 30 GROUP BY department ORDER BY department"),
    (r"attrition|flight risk|resign|turnover", "SELECT department, count(*) FILTER (WHERE risk_band IN ('High','Critical')) AS high_risk, round(avg(risk_score), 1) AS avg_risk FROM v_ro_attrition GROUP BY department ORDER BY avg_risk DESC"),
    (r"overtime|late", "SELECT department, round(avg(overtime_hours), 2) AS avg_overtime_hours, count(*) FILTER (WHERE is_late) AS late_marks FROM v_ro_attendance WHERE work_date >= current_date - 30 GROUP BY department ORDER BY avg_overtime_hours DESC"),
    (r"ticket|helpdesk|sla", "SELECT category, count(*) AS tickets, count(*) FILTER (WHERE sla_breached) AS sla_breached FROM v_ro_tickets GROUP BY category ORDER BY tickets DESC"),
    (r"leave", "SELECT leave_type, sum(days) AS days FROM v_ro_leaves WHERE status = 'APPROVED' AND start_date >= current_date - 90 GROUP BY leave_type ORDER BY days DESC"),
    (r"expense|reimburse|claim", "SELECT category, round(sum(amount)) AS total_inr, count(*) AS claims FROM v_ro_expenses GROUP BY category ORDER BY total_inr DESC"),
    (r"candidate|recruit|hiring|pipeline", "SELECT stage, count(*) AS candidates, round(avg(fit_score)) AS avg_fit FROM v_ro_recruitment GROUP BY stage ORDER BY candidates DESC"),
    (r"payroll|salary|ctc|gross|net pay|tds", "SELECT period_month, sum(total_gross) AS gross, sum(total_net) AS net, sum(total_tds) AS tds FROM v_payroll_aggregates GROUP BY period_month ORDER BY period_month"),
    (r"course|learning|lms|training", "SELECT track, count(*) FILTER (WHERE status = 'COMPLETED') AS completed, count(*) AS enrolled FROM v_ro_learning GROUP BY track ORDER BY enrolled DESC"),
    (r"asset|laptop|warranty", "SELECT asset_type, status, count(*) AS assets FROM v_ro_assets GROUP BY asset_type, status ORDER BY asset_type"),
    (r"attendance|present|check.?in", "SELECT work_date, sum(present) AS present, sum(late) AS late FROM v_attendance_daily WHERE work_date >= current_date - 30 GROUP BY work_date ORDER BY work_date"),
]


async def schema_doc(db: DB) -> str:
    rows = await db.all("SELECT table_name, string_agg(column_name || ' ' || data_type, ', ' ORDER BY ordinal_position) AS cols"
                        " FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY(:t) GROUP BY table_name",
                        t=sorted(sqlguard.ALLOWED_VIEWS))
    return "\n".join(f"{r['table_name']}({r['cols']})" for r in rows)


@router.post("/nl-sql")
@limiter.limit(AI_LIMIT)
async def nl_sql(request: Request, body: SqlIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    sql, mode, explanation = None, "fallback", None
    if ai.enabled():
        g = await ai.generate_json(
            f"Schema (PostgreSQL views, read-only):\n{await schema_doc(db)}\n\nToday is {today_ist()} (IST). Question: {body.question}\n"
            "Return JSON {sql: a single PostgreSQL SELECT using ONLY these views, explanation: one sentence}. No DML, no comments, "
            "aggregate where sensible, alias columns readably, at most 500 rows.", system="You are a senior analytics engineer.", pro=True)
        if isinstance(g, dict) and g.get("sql"):
            sql, mode, explanation = g["sql"], "gemini", g.get("explanation")
    if not sql:
        q = body.question.lower()
        sql = next((s for pat, s in TEMPLATES if re.search(pat, q)), TEMPLATES[0][1])
        explanation = "Matched a curated analytics template (add GEMINI_API_KEY for free-form questions)."
    try:
        result = await sqlguard.run_readonly(sql, p.role, p.user_id, p.employee_id)
    except HTTPException as e:
        await audit(db, p, "NL_SQL_BLOCKED", "nl_sql", None, {"question": body.question, "sql": sql, "reason": e.detail}, client_ip(request))
        # Returned, not raised: an exception would roll back the request transaction and lose the audit row.
        return JSONResponse({"detail": e.detail}, status_code=e.status_code)
    await audit(db, p, "NL_SQL_EXECUTED", "nl_sql", None, {"question": body.question, "rows": len(result["rows"])}, client_ip(request))
    return {**result, "question": body.question, "explanation": explanation, "ai_mode": mode,
            "notice": None if ai.enabled() else ai.FALLBACK_NOTICE}


# ---------------- documents ----------------
TITLES = {"OFFER": "Offer Letter", "APPOINTMENT": "Appointment Letter", "APPRAISAL": "Appraisal Letter",
          "EXPERIENCE": "Experience Certificate", "POLICY_UPDATE": "HR Policy Update"}


async def build_letter(db: DB, a: dict) -> dict:
    lt, notes = str(a.get("letter_type") or "").upper(), str(a.get("notes") or "")
    if lt not in TITLES:
        raise HTTPException(400, f"Unknown letter type - use one of {', '.join(TITLES)}")
    if lt == "OFFER" and not a.get("candidate_id"):
        raise HTTPException(400, "An Offer Letter is issued to a candidate - provide candidate_id")
    if lt in ("APPOINTMENT", "APPRAISAL", "EXPERIENCE") and not a.get("emp_code"):
        raise HTTPException(400, f"An {TITLES[lt]} is issued to an employee - provide emp_code (CGS-0123)")
    person, facts = None, {}
    if lt != "OFFER" and a.get("emp_code"):
        person = await db.one("SELECT e.*, d.name AS department, m.full_name AS manager FROM employees e JOIN departments d ON d.id = e.department_id"
                              " LEFT JOIN employees m ON m.id = e.manager_id WHERE e.emp_code = :c", c=str(a["emp_code"]).upper())
        if not person:
            raise HTTPException(404, "Employee not found")
        rating = await db.one("SELECT rating, increment_recommendation FROM performance_reviews WHERE employee_id = :e AND review_type = 'MANAGER'"
                              " ORDER BY cycle_id DESC LIMIT 1", e=person["id"])
        facts = {"name": person["full_name"], "emp_code": person["emp_code"], "designation": person["designation"], "department": person["department"],
                 "grade": person["grade"], "date_of_joining": str(person["date_of_joining"]), "ctc": inr(person["ctc_annual"]),
                 "location": person["location"], "work_mode": person["work_mode"], "manager": person["manager"] or "the Leadership Team",
                 "last_rating": float(rating["rating"]) if rating else None,
                 "increment_pct": float(rating["increment_recommendation"] or 0) if rating else 0}
    elif lt == "OFFER":
        try:
            cand_id = int(a["candidate_id"])
        except (TypeError, ValueError):
            cand_id = 0
        if not 0 < cand_id < 2**63:  # out-of-range ids would be a bigint DataError (500) and leave the Copilot action PENDING
            raise HTTPException(400, "candidate_id must be a positive number")
        c = await db.one("SELECT c.*, r.title, r.location, r.work_mode, d.name AS department, r.budget_ctc_max FROM candidates c"
                         " JOIN job_requisitions r ON r.id = c.requisition_id JOIN departments d ON d.id = r.department_id WHERE c.id = :i",
                         i=cand_id)
        if not c:
            raise HTTPException(404, "Candidate not found")
        offered = float(c["expected_ctc"] or (float(c["current_ctc"] or 800000) * 1.3))
        facts = {"name": c["full_name"], "designation": c["title"], "department": c["department"], "location": c["location"],
                 "work_mode": c["work_mode"], "ctc": inr(min(offered, float(c["budget_ctc_max"] or offered))), "joining_within_days": c["notice_days"] or 30}
    title = TITLES[lt]
    md = await ai.generate(f"Draft a formal {title} for Creative Genius Solutions Pvt. Ltd. (Indian IT company, Bengaluru, hybrid 10 AM - 7 PM IST). "
                           f"Facts: {facts}. Extra notes: {notes}. Markdown, paragraphs separated by blank lines, no placeholders, "
                           "INR with Indian grouping, mention PF/gratuity/notice period where relevant.", system="You are an HR documentation specialist.")
    if not md:
        f = facts
        today = today_ist().strftime("%d %B %Y")
        if lt == "OFFER":
            md = (f"Date: {today}\n\nDear {f['name']},\n\nWe are delighted to offer you the position of **{f['designation']}** in our {f['department']} team, "
                  f"based in {f['location']} ({f['work_mode'].title()} - 10:00 AM to 7:00 PM IST).\n\nYour annual Cost to Company will be **{f['ctc']}**, "
                  "including Basic, HRA, Special Allowance, Performance Bonus, employer PF and gratuity provision as per company policy.\n\n"
                  f"Please confirm your acceptance and joining date within {f['joining_within_days']} days. This offer is subject to background verification.\n\n"
                  f"{notes}\n\nWelcome to Creative Genius Solutions!")
        elif lt == "APPOINTMENT":
            md = (f"Date: {today}\n\nDear {f['name']} ({f['emp_code']}),\n\nWe are pleased to confirm your appointment as **{f['designation']}** (Grade {f['grade']}) "
                  f"in {f['department']}, effective {f['date_of_joining']}, reporting to {f['manager']}.\n\nYour annual CTC is **{f['ctc']}**. You will be governed "
                  "by company policies including Leave, Hybrid/WFH, IT Security and POSH. Notice period: 60 days.\n\n" + notes)
        elif lt == "APPRAISAL":
            basis = f"your performance rating of **{f['last_rating']}/5**" if f["last_rating"] is not None else "your performance review"
            md = (f"Date: {today}\n\nDear {f['name']},\n\nThank you for your contributions as {f['designation']}. Based on {basis}, "
                  f"we are pleased to announce an increment of **{f['increment_pct']}%** effective 1 April.\n\n{notes}\n\nKeep up the great work!")
        elif lt == "EXPERIENCE":
            md = (f"Date: {today}\n\nTo whomsoever it may concern,\n\nThis is to certify that {f['name']} ({f['emp_code']}) worked with Creative Genius Solutions "
                  f"from {f['date_of_joining']} as {f['designation']} in {f['department']}.\n\nDuring this tenure we found them sincere and professional. "
                  "We wish them success in future endeavours.\n\n" + notes)
        else:
            md = f"Date: {today}\n\nDear Team,\n\n{notes or 'Please note the following update to our HR policies.'}\n\nRegards,\nPeople Operations"
    return {"title": title, "recipient": facts.get("name", "All Employees"), "markdown": md, "facts": facts, "ai_mode": ai.mode()}


@router.post("/documents")
@limiter.limit(AI_LIMIT)
async def documents(request: Request, body: DocIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    doc = await build_letter(db, body.model_dump())
    await audit(db, p, "DOCUMENT_GENERATED", body.letter_type, body.emp_code or body.candidate_id)
    return doc


@router.post("/documents/pdf")
async def document_pdf(body: PdfIn, request: Request, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    pdf = letter_pdf(body.title, body.recipient, body.markdown)
    await audit(db, p, "DOCUMENT_PDF_GENERATED", "documents", None, {"title": body.title, "recipient": body.recipient}, client_ip(request))
    name = re.sub(r"[^A-Za-z0-9]+", "_", f"{body.title}_{body.recipient}")
    return Response(pdf, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{name}.pdf"'})


# ---------------- helpdesk triage ----------------
@router.post("/helpdesk-triage")
@limiter.limit(AI_LIMIT)
async def helpdesk_triage(request: Request, db: DB = Depends(get_db)):
    open_t = await db.all("SELECT id, ticket_no, subject, description, category, priority FROM helpdesk_tickets"
                          " WHERE status IN ('OPEN','IN_PROGRESS') AND ai_triage IS NULL ORDER BY created_at DESC LIMIT 20")
    out = []
    for t in open_t:
        tri = await services.triage_ticket(db, t["subject"], t["description"])
        await db.exec("UPDATE helpdesk_tickets SET ai_triage = CAST(:a AS jsonb), sentiment = :s WHERE id = :i",
                      a=json.dumps(tri, default=str), s=tri.get("sentiment", "NEUTRAL"), i=t["id"])
        out.append({"id": t["id"], "ticket_no": t["ticket_no"], "subject": t["subject"], "current": {"category": t["category"], "priority": t["priority"]},
                    "suggested": {k: tri.get(k) for k in ("category", "team", "priority", "sentiment")},
                    "suggested_resolution": tri.get("suggested_resolution")})
    return {"triaged": len(out), "tickets": out, "ai_mode": ai.mode()}


# ---------------- admin copilot ----------------
async def _letter_exec(db: DB, p: Principal, a: dict) -> dict:
    return await build_letter(db, a)


EXECUTORS: dict[str, agent.Executor] = {
    "generate_letter": _letter_exec, "schedule_interview": schedule_interview, "create_job_requisition": create_requisition,
    "file_helpdesk_ticket": services.create_ticket,
}


async def admin_context(db: DB, p: Principal) -> str:
    k = await db.one("SELECT (SELECT count(*) FROM employees WHERE status IN ('ACTIVE','NOTICE')) AS headcount,"
                     " (SELECT count(*) FROM leave_requests WHERE status = 'PENDING_HR') AS pending_hr_leaves,"
                     " (SELECT count(*) FROM helpdesk_tickets WHERE status IN ('OPEN','IN_PROGRESS') AND sla_due_at < now()) AS sla_breaches,"
                     " (SELECT string_agg(r.id || ':' || r.title, '; ') FROM job_requisitions r WHERE r.status = 'OPEN') AS open_reqs,"
                     " (SELECT string_agg(name, ', ') FROM departments) AS departments")
    return f"Admin {p.email} ({p.role}). Org snapshot: {k}. Candidate ids are numeric; employee codes look like CGS-0123."


@router.post("/chat")
@limiter.limit(AI_LIMIT)
async def chat(request: Request, body: ChatIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    ctx = await admin_context(db, p)
    return await agent.collect(agent.chat_events(db, p, "admin", body.message, body.history, agent.ADMIN_TOOLS, ctx, NAV))


@router.post("/actions/{action_id}/confirm")
async def confirm(action_id: int, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await agent.confirm_action(db, p, action_id, EXECUTORS)


@router.post("/actions/{action_id}/cancel")
async def cancel(action_id: int, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await agent.cancel_action(db, p, action_id)

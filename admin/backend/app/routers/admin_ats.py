"""/api/v1/admin/ats/* — requisitions, Kanban pipeline, AI resume parsing + JD fit scoring, interviews."""
import json
import re
from datetime import datetime

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, EmailStr, Field

from ..core import ai
from ..core.audit import audit
from ..core.common import read_upload
from ..core.db import DB
from ..core.events import notify
from ..core.security import Principal, current_principal, get_db

router = APIRouter(prefix="/api/v1/admin/ats", tags=["admin-ats"])
STAGES = ["APPLIED", "SCREENING", "TECHNICAL", "HR_ROUND", "OFFER", "HIRED", "REJECTED"]


class RequisitionIn(BaseModel):
    title: str = Field(min_length=3, max_length=120)
    department_id: int
    location: str = Field(default="Bengaluru", max_length=40)
    work_mode: str = Field(default="HYBRID", pattern="^(WFH|HYBRID|OFFICE)$")
    openings: int = Field(default=1, ge=1, le=50)
    min_experience: int = Field(default=0, ge=0, le=30)
    max_experience: int = Field(default=5, ge=0, le=40)
    skills: list[str] = Field(default_factory=list, max_length=20)
    description: str = Field(min_length=10, max_length=8000)
    budget_ctc_max: float | None = Field(default=None, gt=0)
    hiring_manager_id: int | None = None


class StageIn(BaseModel):
    stage: str = Field(pattern="^(APPLIED|SCREENING|TECHNICAL|HR_ROUND|OFFER|HIRED|REJECTED)$")


class InterviewIn(BaseModel):
    candidate_id: int
    round: str = Field(min_length=2, max_length=60)
    scheduled_at: datetime
    interviewer_id: int | None = None
    mode: str = Field(default="VIDEO", pattern="^(VIDEO|IN_PERSON)$")


class InterviewPatch(BaseModel):
    status: str = Field(pattern="^(SCHEDULED|COMPLETED|CANCELLED)$")
    rating: int | None = Field(default=None, ge=1, le=5)
    feedback: str | None = Field(default=None, max_length=4000)


SKILL_BANK = ["Python", "Java", "Go", "React", "TypeScript", "JavaScript", "Node.js", "FastAPI", "Django", "PostgreSQL", "MySQL", "MongoDB",
              "AWS", "Azure", "GCP", "Kubernetes", "Docker", "Terraform", "Linux", "CI/CD", "Kafka", "Spark", "SQL", "PyTorch", "TensorFlow",
              "LLMs", "RAG", "Vector DBs", "MLOps", "Statistics", "Time Series", "Playwright", "Selenium", "Cypress", "API Testing", "Figma",
              "Design Systems", "User Research", "Roadmapping", "Agile", "Scrum", "Jira", "Payroll", "TDS", "PF/ESI", "Excel", "Windows",
              "Intune", "Networking", "ITIL", "Observability", "Microservices", "System Design", "Tailwind", "Testing", "Git", "APIs",
              "Tech Hiring", "Sourcing", "Stakeholder Management", "Delivery Management", "BFSI", "Client Management"]


def heuristic_parse(text: str) -> dict:
    low = text.lower()
    skills = [s for s in SKILL_BANK if re.search(rf"(?<![a-z]){re.escape(s.lower())}(?![a-z])", low)]
    exp = re.search(r"(\d+(?:\.\d+)?)\s*\+?\s*(?:years|yrs)", low)
    email = re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", text)
    phone = re.search(r"(?:\+91[\s-]?)?[6-9]\d{9}", text)
    name = next((l.strip() for l in text.splitlines() if l.strip() and len(l.split()) <= 4 and "@" not in l), "Unknown Candidate")
    return {"full_name": name[:80], "email": email[0] if email else None, "phone": phone[0] if phone else None,
            "experience_years": float(exp[1]) if exp else 0.0, "skills": skills}


async def screen(db: DB, cand: dict, req: dict) -> dict:
    """0-100 JD fit score with skill gaps, red/green flags and tailored interview questions."""
    prompt = (f"Job: {req['title']} ({req['min_experience']}-{req['max_experience']} yrs). Required skills: {req['skills']}.\n"
              f"JD: {req['description'][:1500]}\n\nCandidate resume:\n{(cand.get('resume_text') or '')[:6000]}\n\n"
              "Return JSON: {fit_score: 0-100 int, matched_skills: [], missing_skills: [], green_flags: [], red_flags: [], "
              "summary: string, interview_questions: [5 technical questions tailored to gaps], recommendation: ADVANCE|HOLD|REJECT}")
    data = await ai.generate_json(prompt, system="You are a fair, bias-aware technical recruiter. Ignore name, gender, age, college prestige.", pro=True)
    if not isinstance(data, dict) or "fit_score" not in data:
        req_sk = {s.lower() for s in req["skills"]}
        have = {s.lower() for s in (cand.get("skills") or [])}
        matched = sorted(req_sk & have)
        missing = sorted(req_sk - have)
        exp = float(cand.get("experience_years") or 0)
        exp_fit = 1.0 if req["min_experience"] <= exp <= req["max_experience"] + 2 else 0.6 if exp >= req["min_experience"] - 1 else 0.3
        score = round(70 * len(matched) / max(1, len(req_sk)) + 30 * exp_fit)
        data = {"fit_score": score, "matched_skills": matched, "missing_skills": missing,
                "green_flags": [f"{exp:g} years experience"] + ([f"Strong match on {', '.join(matched[:3])}"] if matched else []),
                "red_flags": ([f"Missing {', '.join(missing[:3])}"] if missing else []) + (["Experience outside band"] if exp_fit < 1 else []),
                "summary": f"Rule-based screen: {len(matched)}/{len(req_sk)} required skills matched.",
                "interview_questions": [f"Walk us through a production system where you used {s}." for s in (matched or req["skills"])[:2]] +
                                       [f"How would you ramp up on {s} in your first 30 days?" for s in missing[:3]] or
                                       ["Describe the most complex system you designed end to end."],
                "recommendation": "ADVANCE" if score >= 70 else "HOLD" if score >= 50 else "REJECT", "ai_mode": "fallback"}
    else:
        data["ai_mode"] = "gemini"
    data["fit_score"] = max(0, min(100, int(data["fit_score"])))
    await db.exec("UPDATE candidates SET fit_score = :f, ai_analysis = CAST(:a AS jsonb), stage = CASE WHEN stage = 'APPLIED' THEN 'SCREENING' ELSE stage END"
                  " WHERE id = :i", f=data["fit_score"], a=json.dumps(data), i=cand["id"])
    return data


@router.get("/requisitions")
async def requisitions(db: DB = Depends(get_db)):
    return await db.all("SELECT r.*, d.name AS department, h.full_name AS hiring_manager, count(c.id) AS candidates,"
                        " count(c.id) FILTER (WHERE c.stage NOT IN ('HIRED','REJECTED')) AS active, round(avg(c.fit_score)) AS avg_fit"
                        " FROM job_requisitions r JOIN departments d ON d.id = r.department_id LEFT JOIN employees h ON h.id = r.hiring_manager_id"
                        " LEFT JOIN candidates c ON c.requisition_id = r.id GROUP BY r.id, d.name, h.full_name ORDER BY r.created_at DESC")


async def create_requisition(db: DB, p: Principal, a: dict) -> dict:
    dept = a.get("department_id") or await db.val("SELECT id FROM departments WHERE name ILIKE :n OR code ILIKE :n LIMIT 1",
                                                   n=f"%{a.get('department', '')}%")
    if not dept:
        raise HTTPException(400, "Unknown department")
    row = await db.one(
        "INSERT INTO job_requisitions (title, department_id, location, work_mode, openings, min_experience, max_experience, skills, description,"
        " budget_ctc_max, hiring_manager_id, created_by) VALUES (:t, :d, :l, :w, :o, :mn, :mx, :s, :de, :b, :h, :u) RETURNING *",
        t=a["title"], d=dept, l=a.get("location", "Bengaluru"), w=a.get("work_mode", "HYBRID"), o=a.get("openings") or 1,
        mn=a.get("min_experience") or 0, mx=a.get("max_experience") or 5, s=a.get("skills") or [],
        de=a.get("description") or f"{a['title']} at Creative Genius Solutions (hybrid, 10 AM - 7 PM IST).", b=a.get("budget_ctc_max"),
        h=a.get("hiring_manager_id"), u=p.user_id)
    await audit(db, p, "REQUISITION_CREATED", "job_requisitions", row["id"])
    return row


@router.post("/requisitions")
async def new_requisition(body: RequisitionIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await create_requisition(db, p, body.model_dump())


@router.patch("/requisitions/{req_id}/status")
async def requisition_status(req_id: int, status: str, db: DB = Depends(get_db)):
    if status not in ("OPEN", "ON_HOLD", "CLOSED"):
        raise HTTPException(400, "Invalid status")
    return await db.one("UPDATE job_requisitions SET status = :s WHERE id = :i RETURNING *", s=status, i=req_id)


@router.get("/pipeline")
async def pipeline(requisition_id: int | None = None, db: DB = Depends(get_db)):
    rows = await db.all("SELECT c.id, c.requisition_id, c.full_name, c.email, c.experience_years, c.skills, c.stage, c.fit_score, c.notice_days,"
                        " c.expected_ctc, c.current_ctc, c.created_at, r.title AS requisition, (c.ai_analysis->>'recommendation') AS recommendation"
                        " FROM candidates c JOIN job_requisitions r ON r.id = c.requisition_id WHERE (CAST(:r AS bigint) IS NULL OR c.requisition_id = :r)"
                        " ORDER BY c.fit_score DESC NULLS LAST, c.created_at", r=requisition_id)
    return {"stages": STAGES, "columns": {s: [c for c in rows if c["stage"] == s] for s in STAGES}}


@router.get("/candidates/{cand_id}")
async def candidate(cand_id: int, db: DB = Depends(get_db)):
    c = await db.one("SELECT c.*, r.title AS requisition, r.skills AS required_skills FROM candidates c JOIN job_requisitions r ON r.id = c.requisition_id"
                     " WHERE c.id = :i", i=cand_id)
    if not c:
        raise HTTPException(404, "Candidate not found")
    c["interviews"] = await db.all("SELECT i.*, e.full_name AS interviewer FROM interviews i LEFT JOIN employees e ON e.id = i.interviewer_id"
                                   " WHERE i.candidate_id = :i ORDER BY i.scheduled_at", i=cand_id)
    return c


@router.post("/candidates")
async def add_candidate(requisition_id: int = Form(...), resume_text: str = Form(default="", max_length=20000),
                        file: UploadFile | None = File(default=None),
                        db: DB = Depends(get_db)):
    """AI resume parser: text or file (PDF/image via Gemini Vision; text heuristics offline)."""
    req = await db.one("SELECT * FROM job_requisitions WHERE id = :i", i=requisition_id)
    if not req:
        raise HTTPException(404, "Requisition not found")
    parsed = None
    if file is not None:
        content = await read_upload(file, ("application/pdf", "image/png", "image/jpeg", "image/webp", "text/plain", "text/markdown"))
        if file.content_type in ("application/pdf", "image/png", "image/jpeg", "image/webp"):
            parsed = await ai.generate_json(
                "Parse this resume to JSON: {full_name, email, phone, current_company, experience_years (number), skills: [], "
                "education, resume_text (plain-text transcription, max 4000 chars)}", images=[(content, file.content_type)])
        if not resume_text and file.content_type and file.content_type.startswith("text"):
            resume_text = content.decode("utf-8", "ignore")
    if not isinstance(parsed, dict):
        if not resume_text.strip():
            raise HTTPException(400, "Paste resume text (Gemini key needed to read PDF/image resumes)")
        parsed = heuristic_parse(resume_text)
    text = parsed.get("resume_text") or resume_text
    row = await db.one(
        "INSERT INTO candidates (requisition_id, full_name, email, phone, current_company, experience_years, skills, resume_text, source)"
        " VALUES (:r, :n, :e, :p, :c, :x, :s, :t, 'AI_PARSER') RETURNING *", r=requisition_id, n=(parsed.get("full_name") or "Candidate")[:80],
        e=parsed.get("email") or "unknown@example.com", p=parsed.get("phone"), c=parsed.get("current_company"),
        x=float(parsed.get("experience_years") or 0), s=list(dict.fromkeys(str(s)[:40] for s in (parsed.get("skills") or [])))[:30], t=text[:20000])
    analysis = await screen(db, row, req)
    return {"candidate": row, "parsed": parsed, "analysis": analysis}


@router.post("/candidates/{cand_id}/screen")
async def screen_candidate(cand_id: int, db: DB = Depends(get_db)):
    c = await db.one("SELECT * FROM candidates WHERE id = :i", i=cand_id)
    if not c:
        raise HTTPException(404, "Candidate not found")
    req = await db.one("SELECT * FROM job_requisitions WHERE id = :i", i=c["requisition_id"])
    return await screen(db, c, req)


@router.patch("/candidates/{cand_id}/stage")
async def move_stage(cand_id: int, body: StageIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    row = await db.one("UPDATE candidates SET stage = :s WHERE id = :i RETURNING id, stage, full_name", s=body.stage, i=cand_id)
    if not row:
        raise HTTPException(404, "Candidate not found")
    await audit(db, p, "CANDIDATE_STAGE", "candidates", cand_id, {"stage": body.stage})
    return row


async def schedule_interview(db: DB, p: Principal, a: dict) -> dict:
    when = a["scheduled_at"] if isinstance(a["scheduled_at"], datetime) else datetime.fromisoformat(str(a["scheduled_at"]))
    interviewer = a.get("interviewer_id")
    if not interviewer and a.get("interviewer_emp_code"):
        interviewer = await db.val("SELECT id FROM employees WHERE emp_code = :c", c=a["interviewer_emp_code"])
    cand = await db.one("SELECT id, full_name, stage FROM candidates WHERE id = :i", i=int(a["candidate_id"]))
    if not cand:
        raise HTTPException(404, "Candidate not found")
    row = await db.one("INSERT INTO interviews (candidate_id, round, scheduled_at, interviewer_id, mode, meeting_link) VALUES"
                       " (:c, :r, :t, :i, :m, :link) RETURNING *", c=cand["id"], r=a["round"], t=when, i=interviewer,
                       m=a.get("mode", "VIDEO"), link=f"https://meet.google.com/cgs-{cand['id']}-{int(when.timestamp()) % 100000}")
    if "hr" in a["round"].lower():
        await db.exec("UPDATE candidates SET stage = 'HR_ROUND' WHERE id = :i AND stage IN ('APPLIED','SCREENING','TECHNICAL')", i=cand["id"])
    elif cand["stage"] in ("APPLIED", "SCREENING"):
        await db.exec("UPDATE candidates SET stage = 'TECHNICAL' WHERE id = :i", i=cand["id"])
    if interviewer:
        await notify(db, interviewer, "Interview scheduled", f"{a['round']} with {cand['full_name']} on {when:%d %b %H:%M} IST.", "ATS")
    return row


@router.get("/interviews")
async def interviews(db: DB = Depends(get_db)):
    return await db.all("SELECT i.*, c.full_name AS candidate, r.title AS requisition, e.full_name AS interviewer FROM interviews i"
                        " JOIN candidates c ON c.id = i.candidate_id JOIN job_requisitions r ON r.id = c.requisition_id"
                        " LEFT JOIN employees e ON e.id = i.interviewer_id WHERE i.scheduled_at >= now() - interval '14 days' ORDER BY i.scheduled_at")


@router.post("/interviews")
async def new_interview(body: InterviewIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await schedule_interview(db, p, body.model_dump())


@router.patch("/interviews/{iv_id}")
async def update_interview(iv_id: int, body: InterviewPatch, db: DB = Depends(get_db)):
    row = await db.one("UPDATE interviews SET status = :s, rating = coalesce(:r, rating), feedback = coalesce(:f, feedback) WHERE id = :i RETURNING *",
                       s=body.status, r=body.rating, f=body.feedback, i=iv_id)
    if not row:
        raise HTTPException(404, "Interview not found")
    return row

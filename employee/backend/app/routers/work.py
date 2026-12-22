"""/api/v1/okrs/*, /expenses/*, /assets/my, /helpdesk/*, /lms/* (employee self-service)."""
import json
from datetime import date

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field

from ..core import services
from ..core.common import read_upload
from ..core.db import DB
from ..core.events import notify
from ..core.security import Principal, current_principal, get_db

router = APIRouter(prefix="/api/v1", tags=["self-service"])


class KR(BaseModel):
    title: str = Field(max_length=200)
    target: float = Field(default=100, ge=0, le=1e9, allow_inf_nan=False)
    current: float = Field(default=0, ge=-1e9, le=1e9, allow_inf_nan=False)
    unit: str = Field(default="%", max_length=20)
    weight: int = Field(default=33, ge=1, le=100)


class OkrIn(BaseModel):
    objective: str = Field(min_length=5, max_length=300)
    key_results: list[KR] = Field(min_length=1, max_length=5)
    weight: int = Field(default=25, ge=1, le=100)


class OkrPatch(BaseModel):
    key_results: list[KR] = Field(min_length=1, max_length=5)


class ReviewIn(BaseModel):
    employee_id: int
    review_type: str = Field(pattern="^(SELF|PEER)$")
    rating: float = Field(ge=1, le=5)
    strengths: str = Field(max_length=2000)
    improvements: str = Field(max_length=2000)


class ExpenseIn(BaseModel):
    category: str = Field(pattern="^(TRAVEL|INTERNET|WFH_EQUIPMENT|CLIENT_MEAL)$")
    merchant: str = Field(min_length=2, max_length=120)
    gstin: str | None = Field(default=None, max_length=15)
    invoice_date: date
    amount: float = Field(gt=0, le=500_000)
    description: str | None = Field(default=None, max_length=500)
    receipt_hash: str | None = Field(default=None, pattern="^[0-9a-f]{64}$")
    receipt_sig: str | None = Field(default=None, max_length=64, description="receipt_sig returned by /expenses/ocr for this hash")
    ocr_data: dict | None = None


class TicketIn(BaseModel):
    subject: str = Field(min_length=4, max_length=200)
    description: str = Field(min_length=4, max_length=4000)
    category: str | None = Field(default=None, pattern="^(IT_HARDWARE|IT_SOFTWARE|IT_ACCESS|HR_PAYROLL|HR_LEAVE|HR_POLICY|FACILITIES)$")
    priority: str | None = Field(default=None, pattern="^P[1-4]$")


class CommentIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


class SuggestIn(BaseModel):
    subject: str = Field(min_length=3, max_length=200)
    description: str = Field(default="", max_length=4000)


class ProgressIn(BaseModel):
    progress: int = Field(ge=0, le=100)


def okr_progress(krs: list[dict]) -> float:
    tw = sum(k.get("weight", 1) for k in krs) or 1
    return round(sum(min(100, 100 * k.get("current", 0) / (k.get("target") or 100)) * k.get("weight", 1) for k in krs) / tw, 1)


# ---------------- OKRs & performance ----------------
@router.get("/okrs/cycles")
async def cycles(db: DB = Depends(get_db)):
    return await db.all("SELECT * FROM okr_cycles ORDER BY start_date DESC")


@router.get("/okrs")
async def my_okrs(cycle_id: int | None = None, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    cid = cycle_id or await db.val("SELECT id FROM okr_cycles WHERE status = 'ACTIVE' ORDER BY start_date DESC LIMIT 1")
    rows = await db.all("SELECT * FROM okrs WHERE employee_id = :e AND cycle_id = :c ORDER BY weight DESC, id", e=p.employee_id, c=cid)
    tw = sum(r["weight"] for r in rows) or 1
    score = round(sum(float(r["progress"]) * r["weight"] for r in rows) / tw, 1)
    return {"cycle_id": cid, "okrs": rows, "weighted_progress": score}


@router.post("/okrs")
async def create_okr(body: OkrIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    c = await db.one("SELECT id, end_date FROM okr_cycles WHERE status = 'ACTIVE' ORDER BY start_date DESC LIMIT 1")
    krs = [k.model_dump() for k in body.key_results]
    return await db.one("INSERT INTO okrs (cycle_id, employee_id, objective, key_results, weight, progress, due_date)"
                        " VALUES (:c, :e, :o, CAST(:k AS jsonb), :w, :p, :d) RETURNING *",
                        c=c["id"], e=p.employee_id, o=body.objective, k=json.dumps(krs), w=body.weight, p=okr_progress(krs), d=c["end_date"])


@router.patch("/okrs/{okr_id}")
async def update_okr(okr_id: int, body: OkrPatch, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    krs = [k.model_dump() for k in body.key_results]
    prog = okr_progress(krs)
    status = "DONE" if prog >= 100 else "ON_TRACK" if prog >= 55 else "AT_RISK" if prog >= 30 else "OFF_TRACK"
    row = await db.one("UPDATE okrs SET key_results = CAST(:k AS jsonb), progress = :p, status = :s, updated_at = now()"
                       " WHERE id = :i AND employee_id = :e AND cycle_id IN (SELECT id FROM okr_cycles WHERE status = 'ACTIVE') RETURNING *", k=json.dumps(krs), p=prog, s=status, i=okr_id, e=p.employee_id)
    if not row:
        raise HTTPException(404, "OKR not found or its cycle is closed")
    return row


@router.get("/okrs/reviews")
async def my_reviews(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    # 360 peer feedback is anonymous to the recipient.
    return await db.all("SELECT r.id, r.cycle_id, r.employee_id, r.review_type, r.rating, r.strengths, r.improvements, r.comments,"
                        " r.increment_recommendation, r.status, r.created_at, c.name AS cycle,"
                        " CASE WHEN r.review_type = 'PEER' THEN 'Anonymous peer' ELSE rv.full_name END AS reviewer"
                        " FROM performance_reviews r JOIN okr_cycles c ON c.id = r.cycle_id"
                        " JOIN employees rv ON rv.id = r.reviewer_id WHERE r.employee_id = :e ORDER BY c.start_date DESC, r.review_type",
                        e=p.employee_id)


@router.get("/okrs/reviews/given")
async def reviews_given(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await db.all("SELECT r.*, c.name AS cycle, e.full_name AS employee FROM performance_reviews r JOIN okr_cycles c ON c.id = r.cycle_id"
                        " JOIN employees e ON e.id = r.employee_id WHERE r.reviewer_id = :me AND r.review_type <> 'SELF'"
                        " ORDER BY c.start_date DESC", me=p.employee_id)


@router.post("/okrs/reviews")
async def submit_review(body: ReviewIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    if body.review_type == "SELF" and body.employee_id != p.employee_id:
        raise HTTPException(400, "Self review must be for yourself")
    if body.review_type == "PEER" and body.employee_id == p.employee_id:
        raise HTTPException(400, "Choose a colleague for peer feedback")
    cid = await db.val("SELECT id FROM okr_cycles WHERE status = 'ACTIVE' ORDER BY start_date DESC LIMIT 1")
    row = await db.one(
        "INSERT INTO performance_reviews (cycle_id, employee_id, reviewer_id, review_type, rating, strengths, improvements)"
        " VALUES (:c, :e, :r, :t, :ra, :s, :i) ON CONFLICT (cycle_id, employee_id, reviewer_id, review_type)"
        " DO UPDATE SET rating = EXCLUDED.rating, strengths = EXCLUDED.strengths, improvements = EXCLUDED.improvements RETURNING *",
        c=cid, e=body.employee_id, r=p.employee_id, t=body.review_type, ra=body.rating, s=body.strengths, i=body.improvements)
    if body.review_type == "PEER":
        await notify(db, body.employee_id, "New 360 feedback", "A colleague shared peer feedback for this cycle.", "PERFORMANCE", "/performance")
    return row


# ---------------- expenses ----------------
@router.get("/expenses")
async def my_expenses(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    rows = await db.all("SELECT * FROM expense_claims WHERE employee_id = :e ORDER BY created_at DESC LIMIT 100", e=p.employee_id)
    return {"items": rows, "limits": services.EXPENSE_LIMITS}


@router.post("/expenses")
async def submit_expense(body: ExpenseIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await services.submit_expense(db, p, body.model_dump(mode="json"))


@router.post("/expenses/ocr")
async def ocr(file: UploadFile = File(...), p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    content = await read_upload(file, ("image/jpeg", "image/png", "image/webp", "application/pdf"))
    data = await services.ocr_receipt(content, file.content_type, (file.filename or "receipt")[:200])
    data["receipt_sig"] = services.receipt_sig(p.employee_id, data["receipt_hash"])
    dup = await services.receipt_seen(db, data["receipt_hash"])
    flags = []
    if data.get("amount") and data.get("category"):
        try:
            flags = services.expense_policy_flags(data["category"], float(data["amount"]),
                                                  date.fromisoformat(str(data.get("invoice_date"))[:10]), data.get("gstin"))
        except ValueError:
            flags = []
    if dup:
        flags.append("DUPLICATE_RECEIPT")
    return {**data, "policy_flags": flags, "limits": services.EXPENSE_LIMITS}


# ---------------- assets ----------------
@router.get("/assets/my")
async def my_assets(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await db.all("SELECT a.*, s.assigned_at, s.condition_out FROM asset_assignments s JOIN it_assets a ON a.id = s.asset_id"
                        " WHERE s.employee_id = :e AND s.returned_at IS NULL ORDER BY a.asset_type", e=p.employee_id)


# ---------------- helpdesk ----------------
@router.get("/helpdesk/tickets")
async def my_tickets(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await db.all("SELECT t.*, a.full_name AS assignee_name, (SELECT count(*) FROM ticket_comments c WHERE c.ticket_id = t.id) AS comments"
                        " FROM helpdesk_tickets t LEFT JOIN employees a ON a.id = t.assignee_id WHERE t.employee_id = :e"
                        " ORDER BY t.created_at DESC LIMIT 100", e=p.employee_id)


@router.post("/helpdesk/tickets")
async def raise_ticket(body: TicketIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await services.create_ticket(db, p, body.model_dump())


class TicketStatusIn(BaseModel):
    status: str = Field(pattern="^(CLOSED|OPEN)$")


@router.post("/helpdesk/tickets/{ticket_id}/status")
async def ticket_status(ticket_id: int, body: TicketStatusIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    """Requester can close a resolved ticket or reopen it."""
    row = await db.one("UPDATE helpdesk_tickets SET status = :s, resolved_at = CASE WHEN :s = 'CLOSED' THEN coalesce(resolved_at, now()) END"
                       " WHERE id = :i AND employee_id = :e RETURNING id, ticket_no, status, assignee_id", s=body.status, i=ticket_id, e=p.employee_id)
    if not row:
        raise HTTPException(404, "Ticket not found")
    if body.status == "OPEN" and row["assignee_id"]:
        await notify(db, row["assignee_id"], f"{row['ticket_no']} reopened", "The requester reopened this ticket.", "HELPDESK")
    return row


@router.post("/helpdesk/suggest")
async def suggest(body: SuggestIn, db: DB = Depends(get_db)):
    return await services.triage_ticket(db, body.subject, body.description or body.subject)


@router.get("/helpdesk/tickets/{ticket_id}")
async def ticket(ticket_id: int, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    # Requester or assignee only (RLS additionally hides HR_* tickets from team leads).
    t = await db.one("SELECT t.*, a.full_name AS assignee_name FROM helpdesk_tickets t LEFT JOIN employees a ON a.id = t.assignee_id"
                     " WHERE t.id = :i AND :me IN (t.employee_id, t.assignee_id)", i=ticket_id, me=p.employee_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    t["thread"] = await db.all("SELECT c.*, e.full_name AS author FROM ticket_comments c JOIN employees e ON e.id = c.author_id"
                               " WHERE c.ticket_id = :i ORDER BY c.created_at", i=ticket_id)
    return t


@router.post("/helpdesk/tickets/{ticket_id}/comments")
async def comment(ticket_id: int, body: CommentIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    t = await db.one("SELECT id, assignee_id, ticket_no FROM helpdesk_tickets WHERE id = :i AND :me IN (employee_id, assignee_id)",
                     i=ticket_id, me=p.employee_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    row = await db.one("INSERT INTO ticket_comments (ticket_id, author_id, body) VALUES (:t, :a, :b) RETURNING *",
                       t=ticket_id, a=p.employee_id, b=body.body)
    if t["assignee_id"] and t["assignee_id"] != p.employee_id:
        await notify(db, t["assignee_id"], f"Update on {t['ticket_no']}", body.body[:140], "HELPDESK")
    return row


# ---------------- LMS ----------------
@router.get("/lms/courses")
async def courses(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await db.all("SELECT c.*, en.id AS enrollment_id, en.progress, en.status AS enrollment_status FROM lms_courses c"
                        " LEFT JOIN lms_enrollments en ON en.course_id = c.id AND en.employee_id = :e ORDER BY c.track, c.level", e=p.employee_id)


@router.get("/lms/my")
async def my_learning(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await db.all("SELECT en.*, c.code, c.title, c.track, c.level, c.duration_hours, c.mandatory FROM lms_enrollments en"
                        " JOIN lms_courses c ON c.id = en.course_id WHERE en.employee_id = :e ORDER BY en.status, c.title", e=p.employee_id)


@router.post("/lms/enroll/{course_id}")
async def enroll(course_id: int, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    row = await db.one("INSERT INTO lms_enrollments (course_id, employee_id) VALUES (:c, :e) ON CONFLICT (course_id, employee_id)"
                       " DO NOTHING RETURNING *", c=course_id, e=p.employee_id)
    if not row:
        raise HTTPException(409, "Already enrolled")
    return row


@router.patch("/lms/enrollments/{enr_id}")
async def progress(enr_id: int, body: ProgressIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    done = body.progress >= 100
    row = await db.one(
        "UPDATE lms_enrollments SET progress = :p, status = CASE WHEN :d THEN 'COMPLETED' WHEN :p > 0 THEN 'IN_PROGRESS' ELSE 'ENROLLED' END,"
        " completed_at = CASE WHEN :d THEN coalesce(completed_at, now()) END,"
        " certificate_no = CASE WHEN :d THEN coalesce(certificate_no, 'CGS-CERT-' || id::text || '-' || to_char(now(), 'YYYYMMDD')) END"
        " WHERE id = :i AND employee_id = :e RETURNING *", p=body.progress, d=done, i=enr_id, e=p.employee_id)
    if not row:
        raise HTTPException(404, "Enrollment not found")
    return row

"""Domain actions shared by REST endpoints and AI executors (one code path for every write)."""
import hashlib
import hmac
import json
import re
from datetime import date, datetime, time, timedelta

from fastapi import HTTPException

from . import ai, rag
from .audit import audit
from .common import IST, attendance_metrics, now_ist, today_ist, week_start
from .config import settings
from .db import DB
from .events import notify, publish
from .security import Principal

SLA_HOURS = {"P1": 4, "P2": 8, "P3": 24, "P4": 72}
EXPENSE_LIMITS = {"TRAVEL": 5000, "INTERNET": 1500, "WFH_EQUIPMENT": 15000, "CLIENT_MEAL": 2500}
GSTIN_RE = re.compile(r"^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$")


def _d(v) -> date:
    return v if isinstance(v, date) else date.fromisoformat(str(v)[:10])


async def national_holidays(db: DB, start: date, end: date) -> set[date]:
    return {r["holiday_date"] for r in await db.all(
        "SELECT holiday_date FROM holidays WHERE type = 'NATIONAL' AND holiday_date BETWEEN :s AND :e", s=start, e=end)}


def _working(d: date, hol: set[date]) -> bool:
    return d.weekday() < 5 and d not in hol


async def working_days(db: DB, start: date, end: date) -> int:
    hol = await national_holidays(db, start, end)
    return sum(_working(start + timedelta(days=i), hol) for i in range((end - start).days + 1))


# ---------------- leave ----------------
async def ensure_balances(db: DB, emp_id: int, year: int) -> None:
    """Credit a leave year on first use (Leave Policy: credited 1 Jan; EL carries forward up to 30 days).
    A future year gets its quota only (cf_pending); the carry-forward is added on the first call on/after
    1 Jan of that year, when the previous year's remaining balance is final."""
    if not await db.val("SELECT count(*) FROM leave_balances WHERE employee_id = :e AND year = :y", e=emp_id, y=year):
        await db.exec(
            "INSERT INTO leave_balances (employee_id, leave_type, year, entitled, cf_pending)"
            " SELECT :e, t.code, :y, t.annual_quota, t.carry_forward FROM leave_types t WHERE t.code <> 'PL'"
            " ON CONFLICT DO NOTHING", e=emp_id, y=year)
    if year <= today_ist().year:
        await db.exec(
            "UPDATE leave_balances b SET cf_pending = false, entitled = b.entitled + coalesce(("
            "  SELECT least(30, greatest(p.entitled - p.used - p.pending, 0)) FROM leave_balances p"
            "  WHERE p.employee_id = b.employee_id AND p.leave_type = b.leave_type AND p.year = b.year - 1), 0)"
            " WHERE b.employee_id = :e AND b.year = :y AND b.cf_pending", e=emp_id, y=year)


async def _adjacent_cl_days(db: DB, emp_id: int, start: date, end: date) -> float:
    """CL days already booked back-to-back with [start, end] (only weekends/holidays in between)."""
    lo, hi = start - timedelta(days=14), end + timedelta(days=14)
    hol = await national_holidays(db, lo, hi)
    booked: dict[date, float] = {}
    for r in await db.all("SELECT start_date, end_date, half_day FROM leave_requests WHERE employee_id = :e AND leave_type = 'CL'"
                          " AND status IN ('PENDING_TL','PENDING_HR','APPROVED') AND end_date >= :lo AND start_date <= :hi",
                          e=emp_id, lo=lo, hi=hi):
        for i in range((r["end_date"] - r["start_date"]).days + 1):
            booked[r["start_date"] + timedelta(days=i)] = 0.5 if r["half_day"] else 1.0
    total = 0.0
    for step, d in ((-1, start - timedelta(days=1)), (1, end + timedelta(days=1))):
        while lo <= d <= hi and (d in booked or not _working(d, hol)):
            if d in booked and _working(d, hol):
                total += booked[d]
            d += timedelta(days=step)
    return total


async def apply_leave(db: DB, p: Principal, a: dict) -> dict:
    lt, start, end = a["leave_type"], _d(a["start_date"]), _d(a["end_date"])
    half = bool(a.get("half_day"))
    if end < start:
        raise HTTPException(400, "End date is before start date")
    if start < today_ist() - timedelta(days=30):
        raise HTTPException(400, "Leave older than 30 days must be regularized by HR")
    days = float(await working_days(db, start, end))
    if days <= 0:
        raise HTTPException(400, "Selected dates contain no working days (weekends/holidays)")
    if half:
        if end != start:
            raise HTTPException(400, "Half-day leave must be a single working day")
        days = 0.5
    if lt == "OH" and (half or end != start or not await db.val(
            "SELECT 1 FROM holidays WHERE type = 'RESTRICTED' AND holiday_date = :d", d=start)):
        raise HTTPException(400, "An Optional Holiday must be one full day from the published restricted holiday list"
                                 " [Leave Policy § Optional Holidays]")
    if lt == "CL" and days + await _adjacent_cl_days(db, p.employee_id, start, end) > 3:
        raise HTTPException(400, "Casual Leave cannot exceed 3 consecutive days, including CL already booked next to these dates"
                                 " [Leave Policy § Casual Leave]")
    overlap = await db.val("SELECT count(*) FROM leave_requests WHERE employee_id = :e AND status IN ('PENDING_TL','PENDING_HR','APPROVED')"
                           " AND daterange(start_date, end_date, '[]') && daterange(:s, :t, '[]')", e=p.employee_id, s=start, t=end)
    if overlap:
        raise HTTPException(409, "You already have leave on these dates")
    await ensure_balances(db, p.employee_id, start.year)
    if lt != "PL":
        bal = await db.one("SELECT entitled - used - pending AS available FROM leave_balances WHERE employee_id = :e"
                           " AND leave_type = :t AND year = :y", e=p.employee_id, t=lt, y=start.year)
        if not bal or float(bal["available"]) < days:
            raise HTTPException(400, f"Insufficient {lt} balance ({float(bal['available']) if bal else 0} available, {days} requested)")
    mgr = await db.val("SELECT manager_id FROM employees WHERE id = :e", e=p.employee_id)
    row = await db.one(
        "INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, half_day, reason, status)"
        " VALUES (:e, :t, :s, :n, :d, :h, :r, :st) RETURNING *",
        e=p.employee_id, t=lt, s=start, n=end, d=days, h=half, r=(a.get("reason") or "Personal")[:500],
        st="PENDING_TL" if mgr else "PENDING_HR")
    await db.exec("UPDATE leave_balances SET pending = pending + :d WHERE employee_id = :e AND leave_type = :t AND year = :y",
                  d=days, e=p.employee_id, t=lt, y=start.year)
    if mgr:
        name = await db.val("SELECT full_name FROM employees WHERE id = :e", e=p.employee_id)
        await notify(db, mgr, "Leave approval needed", f"{name} applied {lt} for {days:g} day(s) from {start:%d %b}.", "APPROVAL", "/team")
    return {"id": row["id"], "status": row["status"], "days": days}


async def decide_leave(db: DB, p: Principal, leave_id: int, approve: bool, comment: str | None, stage: str) -> dict:
    lr = await db.one("SELECT * FROM leave_requests WHERE id = :i FOR UPDATE", i=leave_id)
    if not lr:
        raise HTTPException(404, "Leave request not found")
    expected = "PENDING_TL" if stage == "TL" else "PENDING_HR"
    if lr["status"] != expected and not (stage == "HR" and lr["status"] == "PENDING_TL"):
        raise HTTPException(409, f"Request is {lr['status']}")
    if lr["employee_id"] == p.employee_id:
        raise HTTPException(403, "You cannot approve your own leave")
    days = float(lr["days"])
    needs_hr = stage == "TL" and approve and (days > 3 or lr["leave_type"] == "PL")
    new_status = "REJECTED" if not approve else ("PENDING_HR" if needs_hr else "APPROVED")
    col = "tl" if stage == "TL" else "hr"
    await db.exec(f"UPDATE leave_requests SET status = :s, {col}_approver_id = :a, {col}_action_at = now(), {col}_comment = :c WHERE id = :i",
                  s=new_status, a=p.employee_id, c=comment, i=leave_id)
    if new_status in ("APPROVED", "REJECTED"):
        used = days if new_status == "APPROVED" else 0
        await ensure_balances(db, lr["employee_id"], lr["start_date"].year)   # e.g. a January leave approved in December
        await db.exec("UPDATE leave_balances SET pending = greatest(pending - :d, 0), used = used + :u WHERE employee_id = :e"
                      " AND leave_type = :t AND year = :y", d=days, u=used, e=lr["employee_id"], t=lr["leave_type"], y=lr["start_date"].year)
    await notify(db, lr["employee_id"], f"Leave {new_status.replace('_', ' ').lower()}",
                 f"Your {lr['leave_type']} request from {lr['start_date']:%d %b} is {new_status.replace('_', ' ').lower()}.", "LEAVE", "/leaves")
    await audit(db, p, f"LEAVE_{'APPROVE' if approve else 'REJECT'}_{stage}", "leave_requests", leave_id)
    return {"id": leave_id, "status": new_status}


# ---------------- attendance ----------------
def _ist_on(d: date, hhmm: str) -> datetime:
    try:
        h, m = (int(x) for x in str(hhmm).strip().replace(".", ":").split(":")[:2])
        return datetime.combine(d, time(h, m), IST)
    except ValueError:
        raise HTTPException(400, f"Invalid time '{hhmm}' - use HH:MM (24-hour IST)")


async def regularize(db: DB, p: Principal, a: dict) -> dict:
    wd = _d(a["work_date"])
    if wd >= today_ist() or wd < today_ist() - timedelta(days=7):
        raise HTTPException(400, "Regularization is allowed for the past 7 days only [Hybrid Policy § Regularization]")
    if not _working(wd, await national_holidays(db, wd, wd)):
        raise HTTPException(400, "Regularization is only for working days - for work on a weekend or national holiday,"
                                 " request Comp-Off credit instead [Leave Policy § Comp-Off]")
    ci, co = _ist_on(wd, a["check_in"]), _ist_on(wd, a["check_out"])
    if co <= ci:
        raise HTTPException(400, "Check-out must be after check-in")
    await db.exec(
        "INSERT INTO attendance_logs (employee_id, work_date, status, work_mode, source) VALUES (:e, :d, 'ABSENT', 'OFFICE', 'REGULARIZED')"
        " ON CONFLICT (employee_id, work_date) DO NOTHING", e=p.employee_id, d=wd)
    await db.exec("UPDATE attendance_logs SET regularization_status = 'PENDING', regularization_reason = :r, requested_check_in = :ci,"
                  " requested_check_out = :co WHERE employee_id = :e AND work_date = :d",
                  r=a.get("reason", "")[:500], ci=ci, co=co, e=p.employee_id, d=wd)
    mgr = await db.val("SELECT manager_id FROM employees WHERE id = :e", e=p.employee_id)
    if mgr:
        await notify(db, mgr, "Regularization request", f"Attendance regularization for {wd:%d %b} awaits your approval.", "APPROVAL", "/team")
    return {"work_date": wd.isoformat(), "regularization_status": "PENDING"}


async def decide_regularization(db: DB, p: Principal, att_id: int, approve: bool, comment: str | None = None) -> dict:
    r = await db.one("SELECT * FROM attendance_logs WHERE id = :i AND regularization_status = 'PENDING' FOR UPDATE", i=att_id)
    if not r:
        raise HTTPException(404, "No pending regularization")
    if r["employee_id"] == p.employee_id:
        raise HTTPException(403, "You cannot approve your own request")
    if approve:
        ci = r["requested_check_in"] or r["check_in"]
        co = r["requested_check_out"] or r["check_out"]
        if ci is None:
            raise HTTPException(400, "No check-in time to regularize - ask the employee to resubmit with both times")
        m = attendance_metrics(ci, co)
        await db.exec("UPDATE attendance_logs SET regularization_status = 'APPROVED', check_in = coalesce(requested_check_in, check_in),"
                      " check_out = coalesce(requested_check_out, check_out), status = 'PRESENT', source = 'REGULARIZED', is_late = :l, late_minutes = :lm,"
                      " worked_minutes = :w, overtime_minutes = :o WHERE id = :i",
                      l=m["is_late"], lm=m["late_minutes"], w=m["worked_minutes"], o=m["overtime_minutes"], i=att_id)
    else:
        await db.exec("UPDATE attendance_logs SET regularization_status = 'REJECTED' WHERE id = :i", i=att_id)
    await notify(db, r["employee_id"], "Regularization " + ("approved" if approve else "rejected"),
                 f"Your attendance for {r['work_date']:%d %b} was {'approved' if approve else 'rejected'}." + (f" Note: {comment}" if comment else ""),
                 "ATTENDANCE", "/attendance")
    return {"id": att_id, "regularization_status": "APPROVED" if approve else "REJECTED"}


async def check_in(db: DB, p: Principal, work_mode: str, source: str = "WEB", face_verified: bool = False) -> dict:
    now, today = now_ist(), today_ist()
    if today.weekday() >= 5:
        raise HTTPException(400, "Check-in is closed on weekends. Working today? After your shift, request Comp-Off credit"
                                 " under Leaves > Comp-Off (full day, Team Lead approval) [Leave Policy § Comp-Off]")
    existing = await db.one("SELECT * FROM attendance_logs WHERE employee_id = :e AND work_date = :d", e=p.employee_id, d=today)
    if existing and existing["check_in"]:
        raise HTTPException(409, "Already checked in today")
    m = attendance_metrics(now, None)
    row = await db.one(
        "INSERT INTO attendance_logs (employee_id, work_date, check_in, work_mode, status, is_late, late_minutes, source, face_verified)"
        " VALUES (:e, :d, :ci, :wm, 'PRESENT', :l, :lm, :s, :f)"
        " ON CONFLICT (employee_id, work_date) DO UPDATE SET check_in = EXCLUDED.check_in, work_mode = EXCLUDED.work_mode,"
        " status = 'PRESENT', is_late = EXCLUDED.is_late, late_minutes = EXCLUDED.late_minutes, source = EXCLUDED.source,"
        " face_verified = EXCLUDED.face_verified RETURNING *",
        e=p.employee_id, d=today, ci=now, wm=work_mode, l=m["is_late"], lm=m["late_minutes"], s=source, f=face_verified)
    who = await db.one("SELECT e.emp_code, e.full_name, d.name AS department FROM employees e JOIN departments d ON d.id = e.department_id"
                       " WHERE e.id = :e", e=p.employee_id)
    await publish(db, "admins", "checkin", {**who, "work_mode": work_mode, "time": now.strftime("%H:%M"), "check_in": now.isoformat(),
                                            "is_late": m["is_late"], "face_id": face_verified})
    return row


async def check_out(db: DB, p: Principal) -> dict:
    r = await db.one("SELECT * FROM attendance_logs WHERE employee_id = :e AND work_date = :d", e=p.employee_id, d=today_ist())
    if not r or not r["check_in"]:
        raise HTTPException(400, "You have not checked in today")
    if r["check_out"]:
        raise HTTPException(409, "Already checked out")
    m = attendance_metrics(r["check_in"], now_ist())
    return await db.one("UPDATE attendance_logs SET check_out = now(), worked_minutes = :w, overtime_minutes = :o,"
                        " status = CASE WHEN :w < 300 THEN 'HALF_DAY' ELSE 'PRESENT' END WHERE id = :i RETURNING *",
                        w=m["worked_minutes"], o=m["overtime_minutes"], i=r["id"])


async def update_roster(db: DB, p: Principal, a: dict, employee_id: int | None = None) -> dict:
    emp = employee_id or p.employee_id
    ws = week_start(_d(a["week_start"]))
    if ws < week_start(today_ist()):
        raise HTTPException(400, "Cannot edit past weeks")
    loc = await db.val("SELECT location FROM employees WHERE id = :e", e=emp)
    code = {"Bengaluru": "BLR", "Hyderabad": "HYD", "Pune": "PUN", "Chennai": "CHN", "Noida": "NOI"}.get(loc, "BLR")
    days = a.get("days", [])
    if any(not 0 <= int(d["day_of_week"]) <= 4 or d["mode"] not in ("OFFICE", "WFH") for d in days):
        raise HTTPException(400, "Invalid day/mode")   # validated up front so no partial write happens
    skipped = sorted({int(d["day_of_week"]) for d in days if ws + timedelta(days=int(d["day_of_week"])) < today_ist()})
    for d in days:
        dow, mode = int(d["day_of_week"]), d["mode"]
        if dow in skipped:   # past days of the current week keep what was recorded
            continue
        desk = d.get("desk_code") or (f"{code}-3F-D{(emp * 7 + dow) % 120 + 1:03d}" if mode == "OFFICE" else None)
        await db.exec("INSERT INTO hybrid_rosters (employee_id, week_start, day_of_week, mode, desk_code) VALUES (:e, :w, :d, :m, :k)"
                      " ON CONFLICT (employee_id, week_start, day_of_week) DO UPDATE SET mode = EXCLUDED.mode, desk_code = EXCLUDED.desk_code",
                      e=emp, w=ws, d=dow, m=mode, k=desk)
    office = await db.val("SELECT count(*) FROM hybrid_rosters WHERE employee_id = :e AND week_start = :w AND mode = 'OFFICE'", e=emp, w=ws)
    warn = None
    wm = await db.val("SELECT work_mode FROM employees WHERE id = :e", e=emp)
    if wm == "HYBRID" and office < 3:
        warn = f"Hybrid policy expects at least 3 office days; this week has {office} [Hybrid Policy § Work Modes]"
    return {"week_start": ws.isoformat(), "office_days": office, "warning": warn, "skipped_past_days": skipped}


# ---------------- comp-off ----------------
COMP_OFF_MIN_MINUTES = 480   # Leave Policy § Comp-Off: credited for a full day of work


async def request_comp_off(db: DB, p: Principal, a: dict) -> dict:
    wd = _d(a["work_date"])
    if wd > today_ist() or wd < today_ist() - timedelta(days=30):
        raise HTTPException(400, "Comp-Off can be requested for a day worked in the last 30 days")
    if _working(wd, await national_holidays(db, wd, wd)):
        raise HTTPException(400, "Comp-Off is earned only for work on a weekend or national holiday [Leave Policy § Comp-Off]")
    ci, co = _ist_on(wd, a["check_in"]), _ist_on(wd, a["check_out"])
    worked = int((co - ci).total_seconds() // 60)
    if worked < COMP_OFF_MIN_MINUTES:
        raise HTTPException(400, "Comp-Off needs a full day of work (at least 8 hours) [Leave Policy § Comp-Off]")
    if await db.val("SELECT 1 FROM comp_off_requests WHERE employee_id = :e AND work_date = :d AND status <> 'REJECTED'",
                    e=p.employee_id, d=wd):
        raise HTTPException(409, "You already requested Comp-Off for this date")
    row = await db.one(
        "INSERT INTO comp_off_requests (employee_id, work_date, check_in, check_out, worked_minutes, days, reason)"
        " VALUES (:e, :d, :ci, :co, :w, 1, :r) RETURNING id, work_date, days, status",
        e=p.employee_id, d=wd, ci=ci, co=co, w=worked, r=(a.get("reason") or "")[:500])
    mgr = await db.val("SELECT manager_id FROM employees WHERE id = :e", e=p.employee_id)
    if mgr:
        name = await db.val("SELECT full_name FROM employees WHERE id = :e", e=p.employee_id)
        await notify(db, mgr, "Comp-Off approval needed", f"{name} worked on {wd:%a %d %b} and requests 1 day Comp-Off.", "APPROVAL", "/team")
    return row


async def decide_comp_off(db: DB, p: Principal, req_id: int, approve: bool, comment: str | None = None) -> dict:
    c = await db.one("SELECT * FROM comp_off_requests WHERE id = :i FOR UPDATE", i=req_id)
    if not c:
        raise HTTPException(404, "Comp-Off request not found")
    if c["status"] != "PENDING_TL":
        raise HTTPException(409, f"Request is {c['status']}")
    if c["employee_id"] == p.employee_id:
        raise HTTPException(403, "You cannot approve your own request")
    status = "APPROVED" if approve else "REJECTED"
    await db.exec("UPDATE comp_off_requests SET status = :s, approver_id = :a, approver_comment = :c, decided_at = now() WHERE id = :i",
                  s=status, a=p.employee_id, c=comment, i=req_id)
    year = today_ist().year
    if approve:
        await ensure_balances(db, c["employee_id"], year)
        await db.exec("UPDATE leave_balances SET entitled = entitled + :d WHERE employee_id = :e AND leave_type = 'CO' AND year = :y",
                      d=c["days"], e=c["employee_id"], y=year)
    await notify(db, c["employee_id"], f"Comp-Off {status.lower()}",
                 f"Your Comp-Off for {c['work_date']:%d %b} was {status.lower()}." + (f" {float(c['days']):g} day credited to {year} CO balance." if approve else "")
                 + (f" Note: {comment}" if comment else ""), "LEAVE", "/leaves")
    await audit(db, p, f"COMP_OFF_{'APPROVE' if approve else 'REJECT'}", "comp_off_requests", req_id)
    return {"id": req_id, "status": status, "days_credited": float(c["days"]) if approve else 0, "year": year}


# ---------------- expenses ----------------
def expense_policy_flags(category: str, amount: float, invoice_date: date, gstin: str | None) -> list[str]:
    flags = []
    limit = EXPENSE_LIMITS.get(category)
    if limit and amount > limit:
        flags.append(f"{category}_ABOVE_{limit}")
    if (today_ist() - invoice_date).days > 30:
        flags.append("OLDER_THAN_30_DAYS")
    if invoice_date > today_ist():
        flags.append("FUTURE_DATED")
    if gstin and not GSTIN_RE.match(gstin.upper()):
        flags.append("INVALID_GSTIN")
    if amount > 10000:
        flags.append("FINANCE_REVIEW_REQUIRED")
    return flags


def receipt_sig(emp_id: int, receipt_hash: str) -> str:
    """Server-issued proof that this employee uploaded a receipt with this hash via /expenses/ocr."""
    return hmac.new(settings.jwt_secret_key.encode(), f"receipt:{emp_id}:{receipt_hash}".encode(), hashlib.sha256).hexdigest()[:32]


async def receipt_seen(db: DB, receipt_hash: str) -> bool:
    """Across ALL employees (SECURITY DEFINER function; the caller's RLS would hide other people's claims)."""
    return bool(await db.val("SELECT expense_receipt_seen(:h)", h=receipt_hash))


async def submit_expense(db: DB, p: Principal, a: dict) -> dict:
    inv, amt = _d(a["invoice_date"]), float(a["amount"])
    if amt <= 0:
        raise HTTPException(400, "Amount must be positive")
    flags = expense_policy_flags(a["category"], amt, inv, a.get("gstin"))
    h = a.get("receipt_hash")
    if not h:
        flags.append("NO_RECEIPT")
    elif not hmac.compare_digest(str(a.get("receipt_sig") or ""), receipt_sig(p.employee_id, h)):
        flags.append("UNVERIFIED_RECEIPT")
    if h:
        # serialise submissions of one receipt (two tabs / two employees at once): the second waits for the first to
        # commit, and its check (a new statement, so a new snapshot) then sees that claim
        await db.exec("SELECT pg_advisory_xact_lock(hashtextextended(:h, 0))", h=h)
        if await receipt_seen(db, h):
            raise HTTPException(409, "This receipt was already submitted [Expense Policy § General Rules]")
    mgr = await db.val("SELECT manager_id FROM employees WHERE id = :e", e=p.employee_id)
    row = await db.one(
        "INSERT INTO expense_claims (employee_id, category, merchant, gstin, invoice_date, amount, description, receipt_hash,"
        " ocr_data, policy_flags, status) VALUES (:e, :c, :m, :g, :i, :a, :d, :h, CAST(:o AS jsonb), :f, :s) RETURNING id, status, policy_flags",
        e=p.employee_id, c=a["category"], m=(a.get("merchant") or "Unknown")[:120], g=a.get("gstin"), i=inv, a=amt,
        d=(a.get("description") or "")[:500], h=a.get("receipt_hash"), o=json.dumps(a.get("ocr_data")),
        f=flags, s="PENDING_TL" if mgr else "PENDING_FINANCE")
    if mgr:
        await notify(db, mgr, "Expense approval needed", f"New {a['category'].replace('_', ' ').lower()} claim of ₹{amt:,.0f}.", "APPROVAL", "/team")
    return row


async def decide_expense(db: DB, p: Principal, exp_id: int, approve: bool, stage: str, comment: str | None = None) -> dict:
    x = await db.one("SELECT * FROM expense_claims WHERE id = :i FOR UPDATE", i=exp_id)
    if not x:
        raise HTTPException(404, "Expense not found")
    if x["employee_id"] == p.employee_id:
        raise HTTPException(403, "You cannot approve your own claim")
    if stage == "TL" and x["status"] != "PENDING_TL":
        raise HTTPException(409, f"Claim is {x['status']}")
    if stage == "FINANCE" and x["status"] not in ("PENDING_TL", "PENDING_FINANCE"):
        raise HTTPException(409, f"Claim is already {x['status']}")
    if not approve:
        status = "REJECTED"
    elif stage == "TL":
        status = "PENDING_FINANCE" if float(x["amount"]) > 10000 or x["policy_flags"] else "APPROVED"
    else:
        status = "APPROVED"
    await db.exec("UPDATE expense_claims SET status = :s, approver_id = :a, approved_at = now() WHERE id = :i", s=status, a=p.employee_id, i=exp_id)
    await notify(db, x["employee_id"], f"Expense {status.replace('_', ' ').lower()}",
                 f"₹{float(x['amount']):,.0f} at {x['merchant']}." + (f" Note: {comment}" if comment else ""), "EXPENSE", "/expenses")
    return {"id": exp_id, "status": status}


async def ocr_receipt(content: bytes, mime: str, filename: str) -> dict:
    h = hashlib.sha256(content).hexdigest()
    data = await ai.generate_json(
        "Extract this Indian expense receipt as JSON with keys: merchant (string), gstin (string or null), "
        "invoice_date (YYYY-MM-DD), amount (number, INR grand total incl. GST), currency, "
        "category (one of TRAVEL, INTERNET, WFH_EQUIPMENT, CLIENT_MEAL), line_items (array of {description, amount}), confidence (0-1).",
        images=[(content, mime)]) if ai.enabled() else None
    if isinstance(data, dict) and data.get("amount"):
        data["receipt_hash"], data["ai_mode"] = h, "gemini"
        return data
    name = filename.lower()
    cat = "INTERNET" if re.search(r"airtel|jio|act|fiber|broadband", name) else "CLIENT_MEAL" if re.search(r"meal|restaurant|food|dinner", name) \
        else "WFH_EQUIPMENT" if re.search(r"chair|monitor|croma|amazon", name) else "TRAVEL"
    return {"merchant": None, "gstin": None, "invoice_date": today_ist().isoformat(), "amount": None, "category": cat,
            "line_items": [], "confidence": 0, "receipt_hash": h, "ai_mode": "fallback",
            "notice": ai.FALLBACK_NOTICE if not ai.enabled() else "Could not read the receipt - please fill the fields manually."}


# ---------------- helpdesk ----------------
async def triage_ticket(db: DB, subject: str, description: str) -> dict:
    data = await ai.generate_json(
        f"Triage this employee helpdesk ticket for an Indian IT company.\nSubject: {subject}\nDescription: {description}\n"
        "Return JSON: category (IT_HARDWARE|IT_SOFTWARE|IT_ACCESS|HR_PAYROLL|HR_LEAVE|HR_POLICY|FACILITIES), team (IT|HR), "
        "priority (P1 outage/security/blocked, P2 major, P3 normal, P4 request), sentiment (POSITIVE|NEUTRAL|NEGATIVE), "
        "summary (one line), suggested_resolution (2-4 steps).")
    t = f"{subject} {description}".lower()
    if not isinstance(data, dict) or "category" not in data:
        cat = ("IT_ACCESS" if re.search(r"access|permission|login|password|sso|mfa", t) else
               "IT_HARDWARE" if re.search(r"laptop|monitor|keyboard|mouse|battery|screen|charger", t) else
               "IT_SOFTWARE" if re.search(r"vpn|software|install|outlook|teams|license|docker|error", t) else
               "HR_PAYROLL" if re.search(r"salary|payslip|tds|tax|pf|reimburse|form 16", t) else
               "HR_LEAVE" if re.search(r"leave|comp-?off|holiday", t) else
               "FACILITIES" if re.search(r"desk|parking|ac\b|cafeteria|seat", t) else "HR_POLICY")
        pri = "P1" if re.search(r"security|phishing|malware|outage|data leak", t) else "P2" if re.search(r"urgent|blocked|cannot work|asap", t) else "P3"
        neg = re.search(r"frustrat|angry|again|still not|worst|unacceptable", t)
        data = {"category": cat, "team": "HR" if cat.startswith("HR") else "IT", "priority": pri,
                "sentiment": "NEGATIVE" if neg else "NEUTRAL", "summary": subject[:120], "ai_mode": "fallback"}
    else:
        data["ai_mode"] = "gemini"
    ans = await rag.answer(db, f"{subject}. {description}")
    data.setdefault("suggested_resolution", ans["answer"])
    data["policy_citations"] = ans["citations"][:2]
    return data


async def create_ticket(db: DB, p: Principal, a: dict) -> dict:
    tri = await triage_ticket(db, a["subject"], a.get("description") or a["subject"])
    cat = a.get("category") or tri["category"]
    pri = a.get("priority") or tri["priority"]
    team = "HR" if cat.startswith("HR") else "IT"
    assignee = await db.val(
        "SELECT e.id FROM employees e JOIN departments d ON d.id = e.department_id WHERE d.code = :c AND e.status = 'ACTIVE'"
        " ORDER BY (SELECT count(*) FROM helpdesk_tickets t WHERE t.assignee_id = e.id AND t.status IN ('OPEN','IN_PROGRESS')), e.id LIMIT 1",
        c="HR" if team == "HR" else "ITS")
    # Sequence-based (not max(id)): RLS hides other people's tickets, so max() would collide.
    tid = await db.val("SELECT nextval(pg_get_serial_sequence('helpdesk_tickets', 'id'))")
    row = await db.one(
        "INSERT INTO helpdesk_tickets (id, ticket_no, employee_id, category, team, priority, subject, description, assignee_id, sla_due_at,"
        " ai_triage, sentiment) VALUES (:id, :n, :e, :c, :t, :p, :s, :d, :a, now() + make_interval(hours => :h), CAST(:tr AS jsonb), :se)"
        " RETURNING id, ticket_no, category, team, priority, status, sla_due_at",
        id=tid, n=f"TKT-{202600000 + tid}", e=p.employee_id, c=cat, t=team, p=pri, s=a["subject"][:200], d=(a.get("description") or a["subject"])[:4000], a=assignee,
        h=SLA_HOURS[pri], tr=json.dumps(tri, default=str), se=tri.get("sentiment", "NEUTRAL"))
    await publish(db, "admins", "ticket", {"id": row["id"], "ticket_no": row["ticket_no"], "priority": pri, "category": cat, "team": team,
                                           "subject": a["subject"][:120], "sla_due_at": row["sla_due_at"]})
    return {**row, "suggested_resolution": tri.get("suggested_resolution"), "triage": tri}

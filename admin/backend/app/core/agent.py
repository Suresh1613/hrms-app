"""Copilot agent: Gemini function calling with human-in-the-loop confirmation.
State-changing tool calls never write directly - they become a PENDING ai_action_logs row and a
`confirmation` event; the write happens only via confirm_action() when the user clicks Confirm & Execute.
Without a Gemini key a deterministic intent parser produces the same events."""
import json
import re
from datetime import date, timedelta
from typing import AsyncIterator, Awaitable, Callable

from fastapi import HTTPException
from sqlalchemy.exc import DBAPIError

from . import ai, rag
from .audit import audit
from .common import today_ist, week_start
from .db import DB
from .security import Principal

Executor = Callable[[DB, Principal, dict], Awaitable[dict]]

_date = {"type": "string", "description": "ISO date YYYY-MM-DD (IST)"}
TOOLS: dict[str, dict] = {
    "navigate": {"description": "Open a screen in the portal for the user.", "state": False,
                 "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "label": {"type": "string"}}, "required": ["path"]}},
    "apply_leave": {"description": "Apply for leave. leave_type one of CL, SL, EL, CO, PL, OH.", "state": True,
                    "parameters": {"type": "object", "properties": {"leave_type": {"type": "string", "enum": ["CL", "SL", "EL", "CO", "PL", "OH"]},
                                   "start_date": _date, "end_date": _date, "reason": {"type": "string"}, "half_day": {"type": "boolean"}},
                                   "required": ["leave_type", "start_date", "end_date", "reason"]}},
    "regularize_attendance": {"description": "Request attendance regularization for a past date with corrected times (HH:MM IST).", "state": True,
                              "parameters": {"type": "object", "properties": {"work_date": _date, "check_in": {"type": "string"},
                                             "check_out": {"type": "string"}, "reason": {"type": "string"}},
                                             "required": ["work_date", "check_in", "check_out", "reason"]}},
    "submit_expense": {"description": "Submit an expense claim. category TRAVEL, INTERNET, WFH_EQUIPMENT or CLIENT_MEAL. amount in INR.", "state": True,
                       "parameters": {"type": "object", "properties": {"category": {"type": "string", "enum": ["TRAVEL", "INTERNET", "WFH_EQUIPMENT", "CLIENT_MEAL"]},
                                      "merchant": {"type": "string"}, "amount": {"type": "number"}, "invoice_date": _date,
                                      "description": {"type": "string"}}, "required": ["category", "merchant", "amount", "invoice_date"]}},
    "file_helpdesk_ticket": {"description": "Raise an HR or IT helpdesk ticket.", "state": True,
                             "parameters": {"type": "object", "properties": {"subject": {"type": "string"}, "description": {"type": "string"},
                                            "category": {"type": "string", "enum": ["IT_HARDWARE", "IT_SOFTWARE", "IT_ACCESS", "HR_PAYROLL", "HR_LEAVE", "HR_POLICY", "FACILITIES"]},
                                            "priority": {"type": "string", "enum": ["P1", "P2", "P3", "P4"]}}, "required": ["subject", "description"]}},
    "update_hybrid_schedule": {"description": "Set the user's work mode (OFFICE or WFH) for specific weekdays of the current or next week.", "state": True,
                               "parameters": {"type": "object", "properties": {"week_start": _date,
                                              "days": {"type": "array", "items": {"type": "object", "properties": {
                                                  "day_of_week": {"type": "integer", "description": "0=Mon..4=Fri"},
                                                  "mode": {"type": "string", "enum": ["OFFICE", "WFH"]}}, "required": ["day_of_week", "mode"]}}},
                                              "required": ["week_start", "days"]}},
    "generate_letter": {"description": "Generate an HR letter (OFFER, APPOINTMENT, APPRAISAL, EXPERIENCE) for an employee code or candidate id.", "state": True,
                        "parameters": {"type": "object", "properties": {"letter_type": {"type": "string", "enum": ["OFFER", "APPOINTMENT", "APPRAISAL", "EXPERIENCE"]},
                                       "emp_code": {"type": "string"}, "candidate_id": {"type": "integer"}, "notes": {"type": "string"}}, "required": ["letter_type"]}},
    "schedule_interview": {"description": "Schedule an interview for a candidate.", "state": True,
                           "parameters": {"type": "object", "properties": {"candidate_id": {"type": "integer"}, "round": {"type": "string"},
                                          "scheduled_at": {"type": "string", "description": "ISO datetime in IST"}, "interviewer_emp_code": {"type": "string"}},
                                          "required": ["candidate_id", "round", "scheduled_at"]}},
    "create_job_requisition": {"description": "Create a job requisition.", "state": True,
                               "parameters": {"type": "object", "properties": {"title": {"type": "string"}, "department": {"type": "string"},
                                              "openings": {"type": "integer"}, "min_experience": {"type": "integer"}, "max_experience": {"type": "integer"},
                                              "skills": {"type": "array", "items": {"type": "string"}}, "description": {"type": "string"}},
                                              "required": ["title", "department"]}},
}
EMPLOYEE_TOOLS = ["navigate", "apply_leave", "regularize_attendance", "submit_expense", "file_helpdesk_ticket", "update_hybrid_schedule"]
ADMIN_TOOLS = ["navigate", "generate_letter", "schedule_interview", "create_job_requisition", "file_helpdesk_ticket"]


def _tool_specs(names: list[str]) -> list[dict]:
    return [{"name": n, "description": TOOLS[n]["description"], "parameters": TOOLS[n]["parameters"]} for n in names]


def summarize(name: str, a: dict) -> str:
    if name == "apply_leave":
        return f"Apply {a.get('leave_type')} from {a.get('start_date')} to {a.get('end_date')}{' (half day)' if a.get('half_day') else ''} - \"{a.get('reason', '')}\""
    if name == "regularize_attendance":
        return f"Regularize {a.get('work_date')}: {a.get('check_in')} - {a.get('check_out')} IST ({a.get('reason', '')})"
    if name == "submit_expense":
        return f"Submit {a.get('category')} expense ₹{a.get('amount')} at {a.get('merchant')} on {a.get('invoice_date')}"
    if name == "file_helpdesk_ticket":
        return f"Raise {a.get('priority', 'P3')} ticket: {a.get('subject')}"
    if name == "update_hybrid_schedule":
        names = "Mon Tue Wed Thu Fri".split()
        days = ", ".join(f"{names[d['day_of_week']]}={d['mode']}" for d in a.get("days", []) if 0 <= d.get("day_of_week", -1) <= 4)
        return f"Update hybrid roster for week of {a.get('week_start')}: {days}"
    if name == "generate_letter":
        return f"Generate {a.get('letter_type')} letter for {a.get('emp_code') or 'candidate #' + str(a.get('candidate_id'))}"
    if name == "schedule_interview":
        return f"Schedule {a.get('round')} for candidate #{a.get('candidate_id')} at {a.get('scheduled_at')}"
    if name == "create_job_requisition":
        return f"Create requisition '{a.get('title')}' in {a.get('department')} ({a.get('openings', 1)} openings)"
    return name


# ---------------- deterministic fallback intent parser ----------------
WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]


_WD_RE = re.compile(r"\b(next\s+)?(mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?\b")


def _weekday_mentions(t: str) -> list[tuple[int, bool]]:
    """(weekday index, said 'next <day>') in the order the user wrote them."""
    return [(WEEKDAYS.index(next(w for w in WEEKDAYS if w.startswith(m[2][:3]))), bool(m[1])) for m in _WD_RE.finditer(t)]


def _named_weekdays(t: str, today: date, names: list[str], strict_past: bool = False) -> list[date]:
    """Roster form - weekday names -> dates that share one week: next week if 'next week' is said or any named day has
    already passed this week; 'next <day>' always means that day of next week."""
    named = list(dict.fromkeys((i, nx) for i, nx in _weekday_mentions(t) if i < len(names)))
    base = today - timedelta(days=today.weekday())
    shift = bool(re.search(r"\bnext\s+week\b", t)) or any(
        (base + timedelta(days=i) < today) if strict_past else (base + timedelta(days=i) <= today) for i, nx in named if not nx)
    return [base + timedelta(days=i + (7 if nx or shift else 0)) for i, nx in named]


def _weekday_sequence(t: str, today: date) -> list[date]:
    """Leave form - the first named day is its next occurrence after today (next week's if 'next week' / 'next <day>'),
    each later one the first such weekday on/after the previous: 'friday to monday' = Fri -> the following Mon."""
    next_mon = today - timedelta(days=today.weekday()) + timedelta(days=7)
    nw, out = bool(re.search(r"\bnext\s+week\b", t)), []
    for i, nx in _weekday_mentions(t):
        if not out:
            d = next_mon + timedelta(days=i) if nx or nw else today + timedelta(days=(i - today.weekday()) % 7 or 7)
        else:
            d = out[-1] + timedelta(days=(i - out[-1].weekday()) % 7)
            if nx and d < next_mon:
                d = next_mon + timedelta(days=i)
        out.append(d)
    return out


def _last_weekday(t: str, today: date) -> date | None:
    """Regularization form - the first named weekday is its most recent occurrence strictly before today."""
    m = _weekday_mentions(t)
    return today - timedelta(days=(today.weekday() - m[0][0]) % 7 or 7) if m else None


def parse_dates(text: str, today: date) -> list[date]:
    t, found = text.lower(), []
    for m in re.finditer(r"\b(20\d\d)-(\d\d)-(\d\d)\b", t):
        try:
            found.append(date(int(m[1]), int(m[2]), int(m[3])))
        except ValueError:   # e.g. 2026-02-30: ignore rather than crash the chat
            pass
    for m in re.finditer(r"\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*", t):
        mon = MONTHS.index(m[2]) + 1
        y = today.year + (1 if mon < today.month else 0)
        try:
            found.append(date(y, mon, int(m[1])))
        except ValueError:
            pass
    if "day after tomorrow" in t:
        found.append(today + timedelta(days=2))
    elif "tomorrow" in t:
        found.append(today + timedelta(days=1))
    if "yesterday" in t:
        found.append(today - timedelta(days=1))
    if re.search(r"\btoday\b", t):
        found.append(today)
    found += _weekday_sequence(t, today)
    return sorted(set(found))


def parse_times(t: str) -> list[str]:
    """'9:45 am', '6.30pm', '10 am', '18:30' -> 'HH:MM' (24 h)."""
    out = []
    for m in re.finditer(r"\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b|\b(\d{1,2})[:.](\d{2})\b", t):
        h, mi = (int(m[1]) % 12 + (12 if m[3] == "pm" else 0), int(m[2] or 0)) if m[3] else (int(m[4]), int(m[5]))
        out.append(f"{h:02d}:{mi:02d}")
    return out


_LEAVE_NAMES = [("casual", "CL"), ("sick", "SL"), ("earned", "EL"), ("privilege", "EL"), ("comp", "CO"), ("compensatory", "CO"),
                ("optional", "OH"), ("restricted", "OH"), ("parental", "PL"), ("maternity", "PL"), ("paternity", "PL")]


def leave_type_of(message: str) -> str:
    """An explicitly named type wins (first mention); keyword heuristics only when none is named."""
    m = re.search(r"(?i:\b(casual|sick|earned|privilege|comp[- ]?off|compensatory|optional|restricted[- ]holiday|parental|maternity|paternity)\b)"
                  r"|\b(CL|SL|EL|CO|OH|PL)\b(?!-)", message)
    if m:
        return m[2] or next(code for name, code in _LEAVE_NAMES if m[1].lower().startswith(name))
    t = message.lower()
    return "SL" if re.search(r"\b(fever|unwell|ill|illness|doctor|hospital|migraine|flu)\b", t) else \
        "EL" if re.search(r"\b(vacation|trip|holidays)\b", t) else "CL"


def fallback_intent(message: str, allowed: list[str], nav: dict[str, str], today: date) -> tuple[str, dict] | None:
    t = message.lower()
    dates = parse_dates(message, today)
    amount = re.search(r"(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*(?:rupees|inr)", t)
    amt = float((amount[1] or amount[2]).replace(",", "")) if amount else None
    if "apply_leave" in allowed and (re.search(r"\b(leave|day off|time off|vacation|sick|comp[- ]?off|(optional|restricted) holiday)\b", t)
                                     or re.search(r"\b(CL|SL|EL|CO|OH)\b", message)) and re.search(r"\b(apply|take|need|want|book|request|avail)\b", t):
        lt = leave_type_of(message)
        d0 = dates[0] if dates else today + timedelta(days=1)
        d1 = dates[-1] if len(dates) > 1 else d0
        reason = re.sub(r"\s+", " ", message).strip()[:200]
        return "apply_leave", {"leave_type": lt, "start_date": d0.isoformat(), "end_date": d1.isoformat(),
                               "reason": reason, "half_day": bool(re.search(r"\bhalf[- ]?day\b|\b(first|second) half\b", t))}
    if "regularize_attendance" in allowed and re.search(r"regulari[sz]e|forgot to (check|punch)|missed (check|punch)", t):
        times = parse_times(t)
        if len(times) == 1:   # one time: late afternoon, or a check-out phrase with a non-morning time -> the check-out
            h = int(times[0][:2])
            said_out = re.search(r"check[- ]?out|punch[- ]?out|log(?:ged)?[- ]?out|\bleft\b|\bleaving\b", t)
            ci, co = ("10:00", times[0]) if h >= 15 or (said_out and not 8 <= h < 12) else (times[0], "19:00")
        else:
            ci, co = (times + ["10:00", "19:00"])[:2]
        if co <= ci and int(co[:2]) < 12:   # '9:45 to 6:30' without am/pm: the check-out is in the evening
            co = f"{int(co[:2]) + 12:02d}{co[2:]}"
        # regularization is for the past: 'monday' means the last Monday (never today), not the next one
        d0 = next((d for d in dates if d < today), None) or _last_weekday(t, today) or today - timedelta(days=1)
        return "regularize_attendance", {"work_date": d0.isoformat(), "check_in": ci, "check_out": co, "reason": message[:200]}
    if "submit_expense" in allowed and re.search(r"\b(expense|claim|reimburse)", t) and amt:
        cat = "INTERNET" if re.search(r"internet|broadband|wifi|fiber", t) else "WFH_EQUIPMENT" if re.search(r"chair|monitor|headset|keyboard|equipment", t) \
            else "CLIENT_MEAL" if re.search(r"meal|lunch|dinner|client", t) else "TRAVEL"
        merchant = re.search(r"\b(?:at|from)\s+([A-Z][\w&']*(?:\s+[A-Z][\w&']*)*)", message)
        return "submit_expense", {"category": cat, "merchant": merchant[1].strip() if merchant else "Not specified", "amount": amt,
                                  "invoice_date": (dates[0] if dates else today).isoformat(), "description": message[:200]}
    if "update_hybrid_schedule" in allowed and re.search(r"\b(wfh|work from home|office|in-office)\b", t) and re.search(r"\b(set|mark|switch|change|update|plan|make|will)\b", t):
        mode = "WFH" if re.search(r"wfh|work from home|remote", t) else "OFFICE"
        named = _named_weekdays(t, today, WEEKDAYS[:5], strict_past=True)   # today itself can still be changed
        picked = named or [d for d in dates if d >= today]
        if picked:
            ws = week_start(picked[0])   # one roster week per request; explicit dates keep their own week
            days = sorted({d.weekday() for d in picked if week_start(d) == ws and d.weekday() < 5})
            if days:
                return "update_hybrid_schedule", {"week_start": ws.isoformat(), "days": [{"day_of_week": d, "mode": mode} for d in days]}
    if "file_helpdesk_ticket" in allowed and re.search(r"\b(ticket|not working|broken|issue with|problem with|raise|access to)\b", t):
        it = re.search(r"laptop|vpn|monitor|keyboard|access|password|software|install|email|outlook|wifi", t)
        cat = ("IT_ACCESS" if "access" in t else "IT_HARDWARE" if re.search(r"laptop|monitor|keyboard|mouse|battery", t) else "IT_SOFTWARE") if it \
            else "HR_PAYROLL" if re.search(r"salary|payslip|tds|tax|pf", t) else "HR_LEAVE" if "leave" in t else "HR_POLICY"
        return "file_helpdesk_ticket", {"subject": message[:80], "description": message, "category": cat,
                                        "priority": "P2" if re.search(r"urgent|asap|blocked|cannot work", t) else "P3"}
    if "generate_letter" in allowed and re.search(r"\b(letter|certificate)\b", t):
        lt = next((k.upper() for k in ("offer", "appointment", "appraisal", "experience") if k in t), "APPRAISAL")
        code, cand = re.search(r"cgs-\d{4}", t), re.search(r"candidate\s*#?\s*(\d+)", t)
        if code or cand:
            return "generate_letter", {"letter_type": lt, "emp_code": code[0].upper() if code else None,
                                       "candidate_id": int(cand[1]) if cand else None}
    if "schedule_interview" in allowed and "interview" in t:
        cand = re.search(r"candidate\s*#?\s*(\d+)", t)
        if cand:
            d0 = dates[0] if dates else today + timedelta(days=1)
            tm = re.search(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b", t)
            hour = (int(tm[1]) % 12 + (12 if tm[3] == "pm" else 0)) if tm else 15
            return "schedule_interview", {"candidate_id": int(cand[1]), "round": "HR Round" if re.search(r"\bhr\b", t) else "Technical Round",
                                          "scheduled_at": f"{d0.isoformat()}T{hour:02d}:{int(tm[2] or 0) if tm else 0:02d}:00+05:30"}
    if "create_job_requisition" in allowed and re.search(r"requisition|job opening|open a role|new role", t):
        m = re.search(r"(?:for|role)\s+(?:an?\s+)?([a-z0-9 +/.-]{3,60}?)\s+in\s+([a-z &/]+?)(?:\s+with|\s*$|,)", t)
        if m:
            n = re.search(r"(\d+)\s+(?:openings|positions|roles)", t)
            return "create_job_requisition", {"title": m[1].strip().title(), "department": m[2].strip().title(),
                                              "openings": int(n[1]) if n else 1}
    m = re.search(r"\b(?:go to|open|show|take me to|navigate to)\s+(?:my\s+|the\s+)?([a-z &/-]+)", t)
    if m and "navigate" in allowed:
        target = m[1].strip()
        for key, path in nav.items():
            if key in target or target in key:
                return "navigate", {"path": path, "label": key.title()}
    return None


# ---------------- event stream ----------------
async def _tool_event(db: DB, p: Principal, portal: str, name: str, args: dict) -> dict:
    if name not in TOOLS:
        return {"type": "token", "text": f"(Unknown action {name})"}
    if not TOOLS[name]["state"]:
        return {"type": "navigate", "path": args.get("path", "/"), "label": args.get("label") or args.get("path")}
    summary = summarize(name, args)
    row = await db.one(
        "INSERT INTO ai_action_logs (employee_id, portal, tool_name, args, summary) VALUES (:e, :po, :t, CAST(:a AS jsonb), :s)"
        " RETURNING id", e=p.employee_id, po=portal, t=name, a=json.dumps(args, default=str), s=summary)
    return {"type": "confirmation", "action_id": row["id"], "tool": name, "args": args, "summary": summary,
            "title": name.replace("_", " ").title()}


async def chat_events(db: DB, p: Principal, portal: str, message: str, history: list[dict], tool_names: list[str],
                      context: str, nav: dict[str, str]) -> AsyncIterator[dict]:
    hits = await rag.search(db, message, k=3)   # only policy chunks that actually match (see rag.search)
    policy_ctx = "\n\n".join(f"[{h['policy']} § {h['section']}]\n{h['content'][:900]}" for h in hits)
    system = (
        "You are the Creative Genius Solutions HR Copilot inside the "
        f"{'Employee' if portal == 'employee' else 'Admin'} Portal. Today is {today_ist().isoformat()} (IST, Asia/Kolkata). "
        "Be concise, warm and precise. Use ₹ INR and IST. Cite HR policy sections like [Leave Policy § Casual Leave]. "
        "When the user wants to DO something, call the matching tool with complete arguments (resolve relative dates to ISO). "
        "The user will confirm before anything is saved, so do not ask for confirmation in text. "
        f"Navigation paths: {json.dumps(nav)}.\n\nUSER CONTEXT:\n{context}\n\nRELEVANT POLICY EXCERPTS:\n{policy_ctx}"
    )
    yield {"type": "meta", "ai_mode": ai.mode(), "notice": None if ai.enabled() else ai.FALLBACK_NOTICE,
           "citations": [{"policy": h["policy"], "section": h["section"]} for h in hits]}
    if ai.enabled():
        produced = False
        try:
            async for ev in ai.agent_stream(message, history, system, _tool_specs(tool_names)):
                produced = True
                yield await _tool_event(db, p, portal, ev["name"], ev["args"]) if ev["type"] == "tool" else ev
        except RuntimeError:
            if produced:
                yield {"type": "done"}
                return
        else:
            yield {"type": "done"}
            return
    intent = fallback_intent(message, tool_names, nav, today_ist())
    if intent:
        ev = await _tool_event(db, p, portal, *intent)
        if ev["type"] == "confirmation":
            yield {"type": "token", "text": "Here's what I'll do - please review and confirm:"}
        yield ev
    else:
        ans = await rag.answer(db, message) if hits else {"answer": (
            "I can apply leave, regularize attendance, submit expenses, raise tickets, update your hybrid roster, "
            "or answer HR policy questions. Try: *\"Apply casual leave tomorrow for a family function\"*.")}
        for word in re.split(r"(\s+)", ans["answer"]):
            if word:
                yield {"type": "token", "text": word}
    yield {"type": "done"}


async def collect(events: AsyncIterator[dict]) -> dict:
    """Non-streaming HTTP form of chat_events."""
    out = {"text": "", "actions": [], "navigate": None, "ai_mode": ai.mode(), "notice": None, "citations": []}
    async for ev in events:
        if ev["type"] == "token":
            out["text"] += ev["text"]
        elif ev["type"] == "confirmation":
            out["actions"].append(ev)
        elif ev["type"] == "navigate":
            out["navigate"] = ev
        elif ev["type"] == "meta":
            out.update(ai_mode=ev["ai_mode"], notice=ev["notice"], citations=ev["citations"])
    return out


async def confirm_action(db: DB, p: Principal, action_id: int, executors: dict[str, Executor]) -> dict:
    row = await db.one("SELECT * FROM ai_action_logs WHERE id = :i AND employee_id = :e FOR UPDATE", i=action_id, e=p.employee_id)
    if not row:
        raise HTTPException(404, "Action not found")
    if row["status"] != "PENDING":
        raise HTTPException(409, f"Action already {row['status'].lower()}")
    fn = executors.get(row["tool_name"])
    if not fn:
        raise HTTPException(400, "Action not available on this portal")
    try:
        async with db.conn.begin_nested():   # savepoint: a failure undoes the executor's partial writes
            result = await fn(db, p, row["args"])
    except (HTTPException, ValueError, KeyError, TypeError, DBAPIError) as e:   # bad model-supplied args fail the action, not the request
        err = e.detail if isinstance(e, HTTPException) else f"Invalid action details ({type(e).__name__})"
        await db.exec("UPDATE ai_action_logs SET status = 'FAILED', result = CAST(:r AS jsonb), executed_at = now() WHERE id = :i",
                      r=json.dumps({"error": err}), i=action_id)
        return {"status": "FAILED", "error": err}
    await db.exec("UPDATE ai_action_logs SET status = 'EXECUTED', result = CAST(:r AS jsonb), executed_at = now() WHERE id = :i",
                  r=json.dumps(result, default=str), i=action_id)
    await audit(db, p, "AI_ACTION_EXECUTED", row["tool_name"], action_id, {"summary": row["summary"]})
    return {"status": "EXECUTED", "result": result, "summary": row["summary"]}


async def cancel_action(db: DB, p: Principal, action_id: int) -> dict:
    n = await db.exec("UPDATE ai_action_logs SET status = 'CANCELLED', executed_at = now() WHERE id = :i AND employee_id = :e"
                      " AND status = 'PENDING'", i=action_id, e=p.employee_id)
    if not n:
        raise HTTPException(404, "No pending action")
    return {"status": "CANCELLED"}

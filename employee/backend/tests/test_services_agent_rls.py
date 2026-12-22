"""Regressions for leave/attendance/expense rules, comp-off, Copilot fallback parsing, RAG and RLS coverage.
Every DB write runs inside a transaction that is rolled back, so the live database is not changed."""
import base64
import io
import secrets
from contextlib import asynccontextmanager
from datetime import date, datetime, time, timedelta

import pytest
from fastapi import HTTPException

from app.core import agent, ai, rag, services
from app.core.common import IST, today_ist
from app.core.db import DB, engine, set_context, system_tx
from app.core.security import Principal
from app.routers.ai import NAV

from .conftest import DOMAIN, bearer, login

WED = date(2026, 12, 16)   # fixed "today" for parser tests (a Wednesday)
TOOLS = agent.EMPLOYEE_TOOLS


@asynccontextmanager
async def rolled_back(p: Principal | None = None):
    async with engine.connect() as conn:
        tx = await conn.begin()
        try:
            await as_(DB(conn), p)
            yield DB(conn)
        finally:
            await tx.rollback()


async def as_(db: DB, p: Principal | None) -> None:
    await set_context(db.conn, p and p.user_id, p and p.employee_id, p.role if p else "SYSTEM")


async def principal(local: str) -> Principal:
    async with system_tx() as db:
        u = await db.one("SELECT id, employee_id, role, email FROM users WHERE email = :e", e=f"{local}@{DOMAIN}")
    return Principal(u["id"], u["employee_id"], u["role"], u["email"])


def after(d: date, weekday: int) -> date:
    """First date strictly after d with the given weekday."""
    return d + timedelta(days=(weekday - d.weekday() - 1) % 7 + 1)


def last_saturday() -> date:
    t = today_ist()
    return t - timedelta(days=(t.weekday() - 5) % 7 or 7)


async def status_of(coro) -> int:
    try:
        await coro
    except HTTPException as e:
        return e.status_code
    return 200


# ---------------- Copilot fallback parser ----------------
def intent(msg: str, today: date = WED):
    return agent.fallback_intent(msg, TOOLS, NAV, today)


def test_invalid_iso_date_is_ignored_not_a_crash():
    assert agent.parse_dates("Apply leave on 2026-02-30", WED) == []
    assert agent.parse_dates("2026-13-01 and 31 feb", WED) == []
    assert intent("Apply leave on 2026-02-30")[0] == "apply_leave"


@pytest.mark.parametrize("msg,code", [
    ("I will take casual leave tomorrow for a family function", "CL"),
    ("Apply casual leave tomorrow to complete my passport formalities", "CL"),
    ("Apply casual leave on Friday for a short trip to Mysore", "CL"),
    ("Apply casual leave, I'm unwell", "CL"),
    ("I still need leave tomorrow", "CL"),
    ("Need leave tomorrow to pay the electricity bill", "CL"),
    ("Take a day off on friday for the company offsite", "CL"),
    ("Need leave for my computer training", "CL"),
    ("Apply leave tomorrow, I have fever", "SL"),
    ("I am ill, need leave today", "SL"),
    ("Book sick leave for Monday", "SL"),
    ("Apply SL today", "SL"),
    ("Apply comp-off on Friday", "CO"),
    ("apply comp off on friday", "CO"),
    ("I want EL from 21 dec to 24 dec", "EL"),
    ("Apply earned leave next week", "EL"),
    ("Apply privilege leave from monday to wednesday", "EL"),
    ("Apply leave next week for a vacation in Goa", "EL"),
    ("Apply optional holiday on 14 jan for Pongal", "OH"),
    ("Take restricted holiday leave on 14 jan", "OH"),
    ("Apply paternity leave from 4 jan", "PL"),
])
def test_leave_type_phrasings(msg, code):
    name, args = intent(msg)
    assert name == "apply_leave" and args["leave_type"] == code, (msg, args)


@pytest.mark.parametrize("msg,start,end", [
    ("Apply leave from monday to friday next week", "2026-12-21", "2026-12-25"),
    ("I want to take a day off next friday", "2026-12-25", "2026-12-25"),
    ("Need leave on friday", "2026-12-18", "2026-12-18"),
    ("Need leave on monday", "2026-12-21", "2026-12-21"),           # Monday 14th already passed
    ("Apply leave from mon to wed next week", "2026-12-21", "2026-12-23"),
    ("Apply leave on 24 dec", "2026-12-24", "2026-12-24"),
    ("Apply leave from 4 jan to 6 jan", "2027-01-04", "2027-01-06"),
    ("Apply leave from 2026-12-28 to 2026-12-30", "2026-12-28", "2026-12-30"),
    ("Apply leave tomorrow", "2026-12-17", "2026-12-17"),
])
def test_leave_dates(msg, start, end):
    _, a = intent(msg)
    assert (a["start_date"], a["end_date"]) == (start, end), (msg, a)


@pytest.mark.parametrize("msg,half", [
    ("I need leave on behalf of my team for the offsite tomorrow", False),
    ("Apply half day leave tomorrow", True),
    ("Need half-day leave on friday", True),
    ("Take leave for the second half tomorrow", True),
])
def test_half_day_detection(msg, half):
    assert intent(msg)[1]["half_day"] is half


@pytest.mark.parametrize("msg,week,days,mode", [
    ("Mark WFH on 24 dec", "2026-12-21", [3], "WFH"),
    ("I will work from office on 2026-12-24", "2026-12-21", [3], "OFFICE"),
    ("Set WFH on Monday", "2026-12-21", [0], "WFH"),                       # past Monday -> next week
    ("Set WFH on Wednesday and Thursday", "2026-12-14", [2, 3], "WFH"),    # today can still be changed
    ("Plan office on tue and thu next week", "2026-12-21", [1, 3], "OFFICE"),
    ("Mark WFH on friday", "2026-12-14", [4], "WFH"),
])
def test_roster_intent_weeks(msg, week, days, mode):
    name, a = intent(msg)
    assert name == "update_hybrid_schedule"
    assert a["week_start"] == week and [d["day_of_week"] for d in a["days"]] == days and {d["mode"] for d in a["days"]} == {mode}, (msg, a)


@pytest.mark.parametrize("msg,day,ci,co", [
    ("Regularize yesterday, I forgot to check in. I worked 9:45 am to 6:30 pm", "2026-12-15", "09:45", "18:30"),
    ("Regularize 14 dec 10 am to 7 pm", "2026-12-14", "10:00", "19:00"),
    ("I forgot to punch on monday, worked 9.30 to 6.45", "2026-12-14", "09:30", "18:45"),
    ("Regularize yesterday 09:15 to 18:40", "2026-12-15", "09:15", "18:40"),
    ("Regularize yesterday, forgot to check in", "2026-12-15", "10:00", "19:00"),
    ("Regularize yesterday 12 pm to 8:15 pm", "2026-12-15", "12:00", "20:15"),
])
def test_regularize_intent_times(msg, day, ci, co):
    name, a = intent(msg)
    assert name == "regularize_attendance" and (a["work_date"], a["check_in"], a["check_out"]) == (day, ci, co), a


@pytest.mark.parametrize("msg,merchant,amount", [
    ("Claim ₹1,299 internet bill from Airtel for November", "Airtel", 1299),
    ("Submit expense of Rs 850 for client lunch at Truffles yesterday", "Truffles", 850),
    ("Claim Rs 2,400 for client dinner at The Bombay Canteen with the team", "The Bombay Canteen", 2400),
    ("Expense claim for cab, 450 rupees", "Not specified", 450),
])
def test_expense_merchant(msg, merchant, amount):
    name, a = intent(msg)
    assert name == "submit_expense" and a["merchant"] == merchant and a["amount"] == amount, a


# ---------------- chat + RAG ----------------
@pytest.mark.skipif(ai.enabled(), reason="fallback-mode behaviour")
@pytest.mark.parametrize("msg", ["hello", "thanks", "good morning", "what can you do?"])
async def test_greeting_gets_help_not_a_policy_excerpt(client, msg):
    tok = await login(client, "employee")
    r = await client.post("/api/v1/ai/chat", headers=bearer(tok), json={"message": msg, "history": []})
    assert r.status_code == 200 and "I can apply leave" in r.json()["text"] and not r.json()["actions"], r.json()


@pytest.mark.skipif(ai.enabled(), reason="fallback-mode behaviour")
async def test_policy_question_still_answered(client):
    tok = await login(client, "employee")
    r = await client.post("/api/v1/ai/chat", headers=bearer(tok), json={"message": "How many days of earned leave carry forward?"})
    assert r.status_code == 200 and r.json()["text"].startswith("From **") and r.json()["citations"]


async def test_invalid_date_chat_is_200(client):
    tok = await login(client, "employee")
    r = await client.post("/api/v1/ai/chat", headers=bearer(tok), json={"message": "Apply leave on 2026-02-30", "history": []})
    assert r.status_code == 200
    for a in r.json()["actions"]:   # don't leave pending cards behind
        await client.post(f"/api/v1/ai/actions/{a['action_id']}/cancel", headers=bearer(tok))


@pytest.mark.skipif(ai.enabled(), reason="needs Gemini off: the minority model is then searched full-text only")
async def test_rag_searches_every_embedding_model():
    async with rolled_back() as db:
        pid = await db.val("SELECT id FROM hr_policies ORDER BY id LIMIT 1")
        await db.exec("INSERT INTO policy_chunks (policy_id, chunk_index, section, content, embedding, embedding_model)"
                      " VALUES (:p, 999, 'Quokka Allowance', 'Each quokka allowance is paid quarterly.',"
                      " CAST(:e AS double precision[]), 'text-embedding-004')", p=pid, e=[0.01] * 768)
        hits = await rag.search(db, "quokka allowance")
        assert hits and hits[0]["section"] == "Quokka Allowance"
        assert await rag.search(db, "hello") == []
        assert any(h["section"] for h in await rag.search(db, "casual leave consecutive days"))


# ---------------- leave rules ----------------
async def _clear_leave(db: DB, emp: int, lo: date, hi: date, year: int, types=("CL", "OH", "SL")) -> None:
    await as_(db, None)
    await db.exec("DELETE FROM leave_requests WHERE employee_id = :e AND end_date >= :a AND start_date <= :b", e=emp, a=lo, b=hi)
    await services.ensure_balances(db, emp, year)
    await db.exec("UPDATE leave_balances SET entitled = 12, used = 0, pending = 0 WHERE employee_id = :e AND year = :y"
                  " AND leave_type = ANY(CAST(:t AS text[]))", e=emp, y=year, t=list(types))


async def test_half_day_must_be_one_working_day():
    emp = await principal("employee")
    sat = after(today_ist(), 5)
    mon = after(today_ist() + timedelta(days=7), 0)
    async with rolled_back() as db:
        await _clear_leave(db, emp.employee_id, sat, mon + timedelta(days=1), sat.year)
        await _clear_leave(db, emp.employee_id, sat, mon + timedelta(days=1), mon.year)
        await as_(db, emp)
        for s, e in ((sat, sat), (mon, mon + timedelta(days=1))):
            a = {"leave_type": "CL", "start_date": s.isoformat(), "end_date": e.isoformat(), "reason": "x", "half_day": True}
            assert await status_of(services.apply_leave(db, emp, a)) == 400


async def test_casual_leave_cannot_be_split_past_three_days():
    emp = await principal("employee")
    async with rolled_back() as db:
        mon = after(today_ist() + timedelta(days=42), 0)
        while await services.working_days(db, mon, mon + timedelta(days=4)) < 5:
            mon += timedelta(days=7)
        await _clear_leave(db, emp.employee_id, mon - timedelta(days=21), mon + timedelta(days=21), mon.year)
        await as_(db, emp)
        cl = lambda s, n: {"leave_type": "CL", "start_date": s.isoformat(), "end_date": (s + timedelta(days=n)).isoformat(), "reason": "x"}
        assert (await services.apply_leave(db, emp, cl(mon, 2)))["days"] == 3          # Mon-Wed
        with pytest.raises(HTTPException) as e:
            await services.apply_leave(db, emp, cl(mon + timedelta(days=3), 1))        # Thu-Fri -> 5 in a row
        assert e.value.status_code == 400 and "3 consecutive" in e.value.detail
        with pytest.raises(HTTPException):
            await services.apply_leave(db, emp, cl(mon - timedelta(days=3), 0))        # previous Friday (weekend between)
        assert (await services.apply_leave(db, emp, cl(mon + timedelta(days=7), 0)))["days"] == 1   # not adjacent: fine


async def test_optional_holiday_only_on_restricted_list():
    emp = await principal("employee")
    async with system_tx() as db:
        rh = await db.val("SELECT holiday_date FROM holidays WHERE type = 'RESTRICTED' AND holiday_date > :d"
                          " AND extract(isodow FROM holiday_date) < 6 ORDER BY 1 LIMIT 1", d=today_ist())
    if not rh:
        pytest.skip("no upcoming weekday restricted holiday")
    other = rh + timedelta(days=1 if rh.weekday() < 4 else 3)
    async with rolled_back() as db:
        await _clear_leave(db, emp.employee_id, rh - timedelta(days=7), other + timedelta(days=7), rh.year)
        await as_(db, emp)
        oh = lambda d, **k: {"leave_type": "OH", "start_date": d.isoformat(), "end_date": d.isoformat(), "reason": "festival", **k}
        assert await status_of(services.apply_leave(db, emp, oh(other))) == 400
        assert await status_of(services.apply_leave(db, emp, oh(rh, half_day=True))) == 400
        assert (await services.apply_leave(db, emp, oh(rh)))["days"] == 1


async def test_future_year_el_carry_forward_waits_for_new_year(monkeypatch):
    emp = (await principal("employee")).employee_id
    y = today_ist().year
    async with rolled_back() as db:
        await db.exec("DELETE FROM leave_balances WHERE employee_id = :e AND year = :y", e=emp, y=y + 1)
        await services.ensure_balances(db, emp, y)
        await db.exec("UPDATE leave_balances SET entitled = 20, used = 2, pending = 0 WHERE employee_id = :e AND year = :y AND leave_type = 'EL'", e=emp, y=y)
        await services.ensure_balances(db, emp, y + 1)                     # booked early, e.g. a January leave
        el = lambda: db.one("SELECT entitled, cf_pending FROM leave_balances WHERE employee_id = :e AND year = :y AND leave_type = 'EL'", e=emp, y=y + 1)
        assert dict(await el()) == {"entitled": 18, "cf_pending": True}  # quota only
        await db.exec("UPDATE leave_balances SET used = used + 3 WHERE employee_id = :e AND year = :y AND leave_type = 'EL'", e=emp, y=y)
        monkeypatch.setattr(services, "today_ist", lambda: date(y + 1, 1, 2))
        await services.ensure_balances(db, emp, y + 1)
        await services.ensure_balances(db, emp, y + 1)                     # idempotent
        assert dict(await el()) == {"entitled": 18 + 15, "cf_pending": False}   # 20 - 2 - 3 carried once


# ---------------- attendance ----------------
async def test_regularization_rejects_weekends_and_bad_times(client):
    emp = await principal("employee")
    async with rolled_back(emp) as db:
        with pytest.raises(HTTPException) as e:
            await services.regularize(db, emp, {"work_date": last_saturday().isoformat(), "check_in": "10:00", "check_out": "19:00", "reason": "forgot"})
        assert e.value.status_code == 400 and "Comp-Off" in e.value.detail
    with pytest.raises(HTTPException) as e:
        services._ist_on(today_ist(), "09:75")
    assert e.value.status_code == 400
    tok = await login(client, "employee")
    r = await client.post("/api/v1/attendance/regularize", headers=bearer(tok),
                          json={"work_date": (today_ist() - timedelta(days=2)).isoformat(), "check_in": "09:75", "check_out": "25:00", "reason": "forgot to punch"})
    assert r.status_code == 422


async def _pending_regularization(db: DB, emp: int, check_in: datetime | None) -> int:
    d = today_ist() - timedelta(days=1)
    while d.weekday() >= 5:
        d -= timedelta(days=1)
    await db.exec("DELETE FROM attendance_logs WHERE employee_id = :e AND work_date = :d", e=emp, d=d)
    return await db.val(
        "INSERT INTO attendance_logs (employee_id, work_date, check_in, status, work_mode, source, regularization_status,"
        " regularization_reason, requested_check_out) VALUES (:e, :d, :ci, 'PRESENT', 'OFFICE', 'WEB', 'PENDING', 'forgot to check out', :co)"
        " RETURNING id", e=emp, d=d, ci=check_in, co=datetime.combine(d, time(19, 30), IST))


async def test_regularization_approval_with_only_requested_check_out():
    emp, lead = await principal("employee"), await principal("teamlead")
    async with rolled_back() as db:
        d = today_ist() - timedelta(days=1)
        while d.weekday() >= 5:
            d -= timedelta(days=1)
        ci = datetime.combine(d, time(10, 5), IST)
        att = await _pending_regularization(db, emp.employee_id, ci)
        await as_(db, lead)
        assert (await services.decide_regularization(db, lead, att, True))["regularization_status"] == "APPROVED"
        await as_(db, None)
        r = await db.one("SELECT check_in, check_out, status, worked_minutes FROM attendance_logs WHERE id = :i", i=att)
        assert r["check_in"] == ci and r["check_out"] == datetime.combine(d, time(19, 30), IST)
        assert r["status"] == "PRESENT" and r["worked_minutes"] > 500
        att2 = await _pending_regularization(db, emp.employee_id, None)      # nothing to anchor the day on
        assert await status_of(services.decide_regularization(db, lead, att2, True)) == 400


async def test_face_id_without_a_face_detector_is_not_verified(client):
    if ai.enabled():
        pytest.skip("Gemini decides when enabled")
    from PIL import Image
    img = Image.new("L", (480, 360), 90)
    img.paste(180, (120, 80, 360, 280))                       # well lit, contrasty, no face
    buf = io.BytesIO()
    img.convert("RGB").save(buf, "JPEG")
    data = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    tok = await login(client, "employee")
    for extra in ({"local_face_detected": None}, {"local_face_detected": True}, {"local_face_detected": True, "local_method": "guess"}):
        r = await client.post("/api/v1/attendance/face-id", headers=bearer(tok), json={"work_mode": "OFFICE", "consent": True, "image": data, **extra})
        assert r.status_code == 200 and r.json()["verified"] is False, r.json()


# ---------------- comp-off ----------------
async def test_comp_off_request_and_team_lead_credit(monkeypatch):
    emp, lead = await principal("employee"), await principal("teamlead")
    sat, y = last_saturday(), today_ist().year
    req = lambda d, ci="09:00", co="18:30": {"work_date": d.isoformat(), "check_in": ci, "check_out": co, "reason": "release cutover"}
    async with rolled_back() as db:
        await db.exec("DELETE FROM comp_off_requests WHERE employee_id = :e", e=emp.employee_id)
        await services.ensure_balances(db, emp.employee_id, y)
        co_before = await db.val("SELECT entitled FROM leave_balances WHERE employee_id = :e AND year = :y AND leave_type = 'CO'", e=emp.employee_id, y=y)
        await as_(db, emp)
        weekday = sat - timedelta(days=1)
        while await services.working_days(db, weekday, weekday) == 0:
            weekday -= timedelta(days=1)
        assert await status_of(services.request_comp_off(db, emp, req(weekday))) == 400       # working day
        assert await status_of(services.request_comp_off(db, emp, req(sat, "09:00", "12:00"))) == 400   # not a full day
        row = await services.request_comp_off(db, emp, req(sat))
        assert row["status"] == "PENDING_TL"
        assert await status_of(services.request_comp_off(db, emp, req(sat))) == 409
        assert await status_of(services.decide_comp_off(db, emp, row["id"], True)) == 403      # not your own
        await as_(db, lead)
        res = await services.decide_comp_off(db, lead, row["id"], True, "thanks")
        assert res["status"] == "APPROVED" and res["days_credited"] == 1
        await as_(db, None)
        co_after = await db.val("SELECT entitled FROM leave_balances WHERE employee_id = :e AND year = :y AND leave_type = 'CO'", e=emp.employee_id, y=y)
        assert co_after == co_before + 1
        assert await status_of(services.decide_comp_off(db, lead, row["id"], False)) == 409
        # weekend check-in stays blocked and points to the comp-off request
        await as_(db, emp)
        monkeypatch.setattr(services, "today_ist", lambda: sat)
        with pytest.raises(HTTPException) as e:
            await services.check_in(db, emp, "OFFICE")
        assert e.value.status_code == 400 and "Comp-Off" in e.value.detail


async def test_comp_off_api_surface(client):
    lead = await login(client, "teamlead")
    r = await client.get("/api/v1/team/approvals", headers=bearer(lead))
    assert r.status_code == 200 and isinstance(r.json()["comp_offs"], list)
    assert (await client.post("/api/v1/team/comp-off/999999999/decision", headers=bearer(lead), json={"approve": True})).status_code == 404
    emp = await login(client, "employee")
    assert (await client.get("/api/v1/leaves/comp-off", headers=bearer(emp))).status_code == 200
    bad = {"work_date": today_ist().isoformat(), "check_in": "09:00", "check_out": "25:00", "reason": "weekend release"}
    assert (await client.post("/api/v1/leaves/comp-off", headers=bearer(emp), json=bad)).status_code == 422
    assert (await client.post("/api/v1/team/comp-off/1/decision", headers=bearer(emp), json={"approve": True})).status_code == 403


# ---------------- expenses ----------------
async def test_duplicate_receipt_detected_across_employees():
    emp = await principal("employee")
    async with system_tx() as db:
        foreign = await db.val("SELECT receipt_hash FROM expense_claims WHERE employee_id <> :e AND receipt_hash ~ '^[0-9a-f]{64}$'"
                               " AND status <> 'REJECTED' LIMIT 1", e=emp.employee_id)
    claim = lambda h, sig=None: {"category": "TRAVEL", "merchant": "Uber", "amount": 300, "invoice_date": today_ist().isoformat(),
                                 "receipt_hash": h, "receipt_sig": sig}
    async with rolled_back(emp) as db:
        assert await db.val("SELECT count(*) FROM expense_claims WHERE receipt_hash = :h", h=foreign) == 0   # RLS hides it...
        if foreign:
            assert await status_of(services.submit_expense(db, emp, claim(foreign, services.receipt_sig(emp.employee_id, foreign)))) == 409
        fresh = secrets.token_hex(32)
        ok = await services.submit_expense(db, emp, claim(fresh, services.receipt_sig(emp.employee_id, fresh)))
        assert "UNVERIFIED_RECEIPT" not in ok["policy_flags"]
        assert await status_of(services.submit_expense(db, emp, claim(fresh, services.receipt_sig(emp.employee_id, fresh)))) == 409
        other = secrets.token_hex(32)
        assert "UNVERIFIED_RECEIPT" in (await services.submit_expense(db, emp, claim(other, "forged")))["policy_flags"]
        assert "NO_RECEIPT" in (await services.submit_expense(db, emp, claim(None)))["policy_flags"]
        assert await db.val("SELECT current_setting('app.current_user_role')") == "EMPLOYEE"   # definer restored the context


# ---------------- copilot executor atomicity ----------------
async def test_failed_action_rolls_back_partial_writes():
    emp = await principal("employee")

    async def half_done(db: DB, p: Principal, a: dict) -> dict:
        await db.exec("INSERT INTO notifications (employee_id, title, body) VALUES (:e, 'partial-write-probe', 'x')", e=p.employee_id)
        raise HTTPException(400, "Invalid day/mode")

    async with rolled_back(emp) as db:
        aid = await db.val("INSERT INTO ai_action_logs (employee_id, portal, tool_name, args, summary)"
                           " VALUES (:e, 'employee', 'update_hybrid_schedule', CAST('{}' AS jsonb), 'probe') RETURNING id", e=emp.employee_id)
        res = await agent.confirm_action(db, emp, aid, {"update_hybrid_schedule": half_done})
        assert res == {"status": "FAILED", "error": "Invalid day/mode"}
        assert await db.val("SELECT count(*) FROM notifications WHERE title = 'partial-write-probe'") == 0
        assert await db.val("SELECT status FROM ai_action_logs WHERE id = :i", i=aid) == "FAILED"


# ---------------- team calendar ----------------
async def test_team_calendar_size_counts_reports_too(client):
    lead = await login(client, "teamlead")
    me = lead["user"]["employee_id"]
    r = (await client.get("/api/v1/leaves/team-calendar", headers=bearer(lead))).json()
    async with system_tx() as db:
        mgr = await db.val("SELECT manager_id FROM employees WHERE id = :e", e=me)
        peers = {x["id"] for x in await db.all("SELECT id FROM employees WHERE manager_id = :m AND status = 'ACTIVE'", m=mgr)}
        reports = {x["id"] for x in await db.all("SELECT id FROM employees WHERE manager_id = :m AND status = 'ACTIVE'", m=me)}
    assert r["team_size"] == len(peers | reports | {me}) and reports


# ---------------- RLS coverage ----------------
async def test_team_lead_cannot_open_reports_hr_tickets(client):
    lead = await principal("teamlead")
    async with rolled_back(lead) as db:
        hr = await db.val("SELECT count(*) FROM helpdesk_tickets WHERE category LIKE 'HR%' AND :me NOT IN (employee_id, coalesce(assignee_id, 0))", me=lead.employee_id)
        it = await db.val("SELECT id FROM helpdesk_tickets WHERE category NOT LIKE 'HR%' AND :me NOT IN (employee_id, coalesce(assignee_id, 0)) LIMIT 1",
                          me=lead.employee_id)
    assert hr == 0
    async with system_tx() as db:
        hr_id = await db.val("SELECT t.id FROM helpdesk_tickets t JOIN employees e ON e.id = t.employee_id WHERE e.manager_id = :m"
                             " AND t.category LIKE 'HR%' AND coalesce(t.assignee_id, 0) <> :m LIMIT 1", m=lead.employee_id)
    tok = await login(client, "teamlead")
    for tid in filter(None, (hr_id, it)):
        assert (await client.get(f"/api/v1/helpdesk/tickets/{tid}", headers=bearer(tok))).status_code == 404
        assert (await client.post(f"/api/v1/helpdesk/tickets/{tid}/comments", headers=bearer(tok), json={"body": "hi"})).status_code == 404


async def test_team_lead_cannot_comment_on_reports_it_ticket():
    from sqlalchemy.exc import DBAPIError
    lead = await principal("teamlead")
    async with rolled_back(lead) as db:
        it = await db.val("SELECT id FROM helpdesk_tickets WHERE :me NOT IN (employee_id, coalesce(assignee_id, 0)) LIMIT 1", me=lead.employee_id)
        if not it:
            pytest.skip("no visible team ticket")
        with pytest.raises(DBAPIError):
            await db.exec("INSERT INTO ticket_comments (ticket_id, author_id, body) VALUES (:t, :a, 'x')", t=it, a=lead.employee_id)


async def test_rls_hides_credentials_audit_and_ats_from_employees():
    emp = await principal("employee")
    async with rolled_back(emp) as db:
        assert await db.val("SELECT count(*) FROM users") == 1
        assert await db.val("SELECT count(*) FROM users WHERE id <> :u", u=emp.user_id) == 0
        assert await db.val("SELECT count(*) FROM refresh_tokens WHERE user_id <> :u", u=emp.user_id) == 0
        assert await db.val("SELECT count(*) FROM mfa_secrets WHERE user_id <> :u", u=emp.user_id) == 0
        for t in ("audit_logs", "candidates", "interviews", "job_requisitions"):
            assert await db.val(f"SELECT count(*) FROM {t}") == 0, t
        assert await db.val("SELECT count(*) FROM payroll_runs WHERE status NOT IN ('LOCKED','PUBLISHED')") == 0
        assert await db.val("SELECT count(DISTINCT role) FROM v_employee_directory") >= 3     # roles via definer function
        assert await db.val("SELECT current_setting('app.current_user_role')") == "EMPLOYEE"
    async with system_tx() as db:
        assert await db.val("SELECT count(*) FROM users") > 1

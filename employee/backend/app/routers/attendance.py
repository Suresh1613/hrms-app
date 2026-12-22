"""/api/v1/attendance/* — check-in/out (10:00-19:00 IST), Face-ID, history heatmap, regularization, hybrid roster."""
import base64
import io
from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from ..core import ai, services
from ..core.common import today_ist, week_start
from ..core.db import DB
from ..core.security import Principal, current_principal, get_db

router = APIRouter(prefix="/api/v1/attendance", tags=["attendance"])


HHMM = r"^([01]?\d|2[0-3]):[0-5]\d$"


class CheckIn(BaseModel):
    work_mode: str = Field(pattern="^(OFFICE|WFH)$")


class FaceCheckIn(BaseModel):
    work_mode: str = Field(pattern="^(OFFICE|WFH)$")
    consent: bool
    image: str = Field(max_length=3_000_000, description="data:image/jpeg;base64,...")
    local_face_detected: bool | None = None
    local_method: str | None = Field(default=None, max_length=40, description="'FaceDetector' when the browser Shape Detection API ran")


class Regularize(BaseModel):
    work_date: date
    check_in: str = Field(pattern=HHMM)
    check_out: str = Field(pattern=HHMM)
    reason: str = Field(min_length=5, max_length=500)


class RosterDay(BaseModel):
    day_of_week: int = Field(ge=0, le=4)
    mode: str = Field(pattern="^(OFFICE|WFH)$")
    desk_code: str | None = Field(default=None, max_length=20)


class RosterIn(BaseModel):
    week_start: date
    days: list[RosterDay] = Field(min_length=1, max_length=5)


@router.get("/today")
async def today(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    t = today_ist()
    rec = await db.one("SELECT * FROM attendance_logs WHERE employee_id = :e AND work_date = :d", e=p.employee_id, d=t)
    planned = await db.one("SELECT mode, desk_code FROM hybrid_rosters WHERE employee_id = :e AND week_start = :w AND day_of_week = :d",
                           e=p.employee_id, w=week_start(t), d=t.weekday()) if t.weekday() < 5 else None
    wm = await db.val("SELECT work_mode FROM employees WHERE id = :e", e=p.employee_id)
    default = planned["mode"] if planned else ("WFH" if wm == "WFH" else "OFFICE")
    hol = await db.one("SELECT name, type FROM holidays WHERE holiday_date = :d", d=t)
    return {"date": t, "record": rec, "planned_mode": default, "desk_code": planned["desk_code"] if planned else None,
            "is_weekend": t.weekday() >= 5, "holiday": hol, "shift": {"start": "10:00", "end": "19:00", "grace_until": "10:15"}}


@router.post("/check-in")
async def check_in(body: CheckIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await services.check_in(db, p, body.work_mode)


@router.post("/check-out")
async def check_out(p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await services.check_out(db, p)


@router.post("/face-id")
async def face_id(body: FaceCheckIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    """Opt-in Face-ID: image is verified in memory and never stored."""
    if not body.consent:
        raise HTTPException(400, "Explicit consent is required for Face-ID check-in")
    try:
        raw = base64.b64decode(body.image.split(",", 1)[-1], validate=False)
        from PIL import Image, ImageStat
        img = Image.open(io.BytesIO(raw)).convert("L")
        stat = ImageStat.Stat(img.resize((64, 64)))
    except Exception:
        raise HTTPException(400, "Could not read the camera snapshot")
    brightness, contrast = stat.mean[0], stat.stddev[0]
    verdict = {"mode": "local", "brightness": round(brightness), "contrast": round(contrast)}
    # Local fallback verifies only when the browser's FaceDetector actually found a face; brightness alone proves nothing.
    detector_ran = body.local_method == "FaceDetector" and body.local_face_detected is not None
    ok = 45 <= brightness <= 225 and contrast >= 18 and detector_ran and body.local_face_detected is True
    if not detector_ran:
        verdict["reason"] = "no face detector on this device"
    if ai.enabled():
        g = await ai.generate_json(
            "Attendance liveness check. Return JSON {face_detected: bool, single_person: bool, centered: bool, "
            "looks_like_photo_of_screen: bool, confidence: number}.", images=[(raw, "image/jpeg")])
        if isinstance(g, dict):
            verdict = {"mode": "gemini-vision", **g}
            ok = bool(g.get("face_detected")) and bool(g.get("single_person", True)) and not g.get("looks_like_photo_of_screen")
    if not ok:
        return {"verified": False, "verdict": verdict,
                "message": "Face-ID is not available on this browser (no face detector) - use standard check-in."
                if verdict.get("reason") else "Face not verified - improve lighting and center your face, or use standard check-in."}
    rec = await services.check_in(db, p, body.work_mode, source="FACE_ID", face_verified=True)
    return {"verified": True, "verdict": verdict, "record": rec}


@router.get("/history")
async def history(days: int = Query(90, ge=7, le=180), p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    rows = await db.all("SELECT id, work_date, check_in, check_out, work_mode, status, is_late, late_minutes, worked_minutes,"
                        " overtime_minutes, source, regularization_status FROM attendance_logs WHERE employee_id = :e"
                        " AND work_date >= :s ORDER BY work_date DESC", e=p.employee_id, s=today_ist() - timedelta(days=days))
    present = [r for r in rows if r["status"] in ("PRESENT", "HALF_DAY")]
    return {"records": rows, "summary": {
        "present_days": len(present), "wfh_days": sum(r["work_mode"] == "WFH" for r in present),
        "office_days": sum(r["work_mode"] == "OFFICE" for r in present), "late_days": sum(r["is_late"] for r in rows),
        "overtime_hours": round(sum(r["overtime_minutes"] for r in rows) / 60, 1),
        "avg_worked_hours": round(sum(r["worked_minutes"] for r in present) / 60 / max(1, len(present)), 2)},
        "monthly": await db.all("SELECT * FROM v_attendance_monthly WHERE employee_id = :e ORDER BY month", e=p.employee_id)}


@router.post("/regularize")
async def regularize(body: Regularize, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await services.regularize(db, p, body.model_dump())


@router.get("/roster")
async def roster(week: date | None = None, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    ws = week_start(week or today_ist())
    rows = await db.all("SELECT day_of_week, mode, desk_code FROM hybrid_rosters WHERE employee_id = :e AND week_start = :w ORDER BY 1",
                        e=p.employee_id, w=ws)
    wm = await db.val("SELECT work_mode FROM employees WHERE id = :e", e=p.employee_id)
    have = {r["day_of_week"] for r in rows}
    default = "WFH" if wm == "WFH" else "OFFICE"
    rows += [{"day_of_week": d, "mode": default, "desk_code": None} for d in range(5) if d not in have]
    return {"week_start": ws, "work_mode": wm, "days": sorted(rows, key=lambda r: r["day_of_week"])}


@router.put("/roster")
async def set_roster(body: RosterIn, p: Principal = Depends(current_principal), db: DB = Depends(get_db)):
    return await services.update_roster(db, p, body.model_dump(mode="json"))


@router.get("/holidays")
async def holidays(year: int | None = None, db: DB = Depends(get_db)):
    y = year or today_ist().year
    return await db.all("SELECT holiday_date, name, type FROM holidays WHERE extract(year FROM holiday_date) = :y ORDER BY 1", y=y)

"""/api/v1/auth/* — login, MFA, rotating refresh, logout, me, password change (identical on both portals).

Account gate: while users.must_change_password is set, or org_settings.security.enforce_mfa is on and the user has
no MFA, the access token carries that flag and every non-auth route answers 403 PASSWORD_CHANGE_REQUIRED /
MFA_SETUP_REQUIRED (security.current_principal). The routes here use auth_principal so the user can fix it."""
import base64
import io

import qrcode
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, EmailStr, Field

from ..core import crypto
from ..core.audit import audit
from ..core.common import AUTH_LIMIT, client_ip, limiter
from ..core.config import settings
from ..core.db import DB, system_tx
from ..core.security import (Principal, auth_db, auth_principal, create_access_token, create_mfa_challenge, decode_token,
                             hash_password, issue_refresh_token, new_recovery_codes, new_totp_secret, now_utc,
                             revoke_family, rotate_refresh_token, sha256, totp_step, verify_password)

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])
MAX_FAILED, LOCK_MINUTES = 5, 15


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class MfaVerifyIn(BaseModel):
    mfa_token: str = Field(min_length=1, max_length=2000)
    code: str = Field(min_length=6, max_length=12)


class CodeIn(BaseModel):
    code: str = Field(min_length=6, max_length=12)


class PasswordIn(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=1, max_length=128)


PROFILE_SQL = """
SELECT u.id AS user_id, u.email, u.role, u.mfa_enabled, u.must_change_password,
       (coalesce((SELECT (s.value->>'enforce_mfa')::boolean FROM org_settings s WHERE s.key = 'security'), false)
        AND NOT u.mfa_enabled) AS mfa_setup_required,
       e.id AS employee_id, e.emp_code, e.full_name,
       e.first_name, e.designation, e.grade, e.work_mode, e.location, e.date_of_joining, e.skills,
       d.name AS department, d.id AS department_id, m.full_name AS manager_name, m.id AS manager_id,
       (SELECT count(*) FROM employees r WHERE r.manager_id = e.id) AS direct_reports
FROM users u JOIN employees e ON e.id = u.employee_id JOIN departments d ON d.id = e.department_id
LEFT JOIN employees m ON m.id = e.manager_id WHERE u.id = :u
"""


async def load_profile(db: DB, user_id: int) -> dict:
    return await db.one(PROFILE_SQL, u=user_id)


async def _session(db: DB, user_id: int) -> dict:
    """Access token + profile; the token's account-gate claims are taken from the same fresh profile row."""
    user = await load_profile(db, user_id)
    return {"access_token": create_access_token(user), "token_type": "bearer",
            "expires_in": settings.access_token_expire_minutes * 60, "user": user}


# Lock decided in SQL on the current row. Every credential check first takes the users row FOR NO KEY UPDATE, so
# concurrent attempts on one account are serialised and each sees the lock the previous one set (no burst of
# guesses past MAX_FAILED). Hitting an expired lock restarts the count, so one bad attempt per window can no
# longer re-lock an account forever.
_FAIL_SQL = """
UPDATE users SET
  failed_logins = CASE WHEN locked_until <= now() THEN 1 ELSE failed_logins + 1 END,
  locked_until = CASE WHEN (CASE WHEN locked_until <= now() THEN 1 ELSE failed_logins + 1 END) >= :mx
                      THEN now() + make_interval(mins => :m)
                      WHEN locked_until <= now() THEN NULL
                      ELSE locked_until END
WHERE id = :u
"""


async def _register_failure(db: DB, user_id: int) -> None:
    """Password and MFA-code failures share one per-account counter (MAX_FAILED -> LOCK_MINUTES lock)."""
    await db.exec(_FAIL_SQL, mx=MAX_FAILED, m=LOCK_MINUTES, u=user_id)


def _locked(u: dict) -> HTTPException | None:
    if u["locked_until"] and u["locked_until"] > now_utc():
        return HTTPException(423, "Account temporarily locked after repeated failures. Try again later.")
    return None


async def _totp_ok(db: DB, user_id: int, secret_enc: str, code: str) -> bool:
    """Valid TOTP code that has not been used before (each time-step is accepted once)."""
    step = totp_step(crypto.decrypt(secret_enc), code)
    return step is not None and await db.exec(
        "UPDATE mfa_secrets SET last_totp_step = :s WHERE user_id = :u AND (last_totp_step IS NULL OR last_totp_step < :s)",
        s=step, u=user_id) == 1


def password_problem(pw: str) -> str | None:
    if (len(pw) < 12 or not any(c.islower() for c in pw) or not any(c.isupper() for c in pw)
            or not any(c.isdigit() for c in pw) or all(c.isalnum() for c in pw)):
        return "Password must be at least 12 characters with upper and lower case letters, a number and a symbol"
    return None


def _check_origin(request: Request) -> None:
    """CSRF guard for the cookie-carrying endpoints. SameSite=Lax does not separate localhost ports (every app on
    localhost is "same-site"), so a browser request must come from one of this API's own UIs. Non-browser clients send
    no Origin and have no cookie to abuse."""
    origin = request.headers.get("origin")
    if origin is not None and origin not in settings.origins:
        raise HTTPException(403, "Cross-origin request refused")


def _set_cookie(response: Response, token: str) -> None:
    response.set_cookie(settings.refresh_cookie, token, httponly=True, samesite="lax", path="/",
                        secure=settings.app_env != "development",
                        max_age=settings.refresh_token_expire_days * 86400)


async def _complete_login(db: DB, user: dict, request: Request, response: Response) -> dict:
    rt = await issue_refresh_token(db, user["id"], ua=request.headers.get("user-agent", ""), ip=client_ip(request))
    _set_cookie(response, rt)
    await db.exec("UPDATE users SET last_login_at = now(), failed_logins = 0, locked_until = NULL WHERE id = :u", u=user["id"])
    p = Principal(user["id"], user["employee_id"], user["role"], user["email"])
    await audit(db, p, "LOGIN", "users", user["id"], ip=client_ip(request))
    result = await _session(db, user["id"])
    return {**result, "mfa_setup_required": result["user"]["mfa_setup_required"]}


@router.post("/login")
@limiter.limit(AUTH_LIMIT)
async def login(request: Request, response: Response, body: LoginIn):
    _check_origin(request)
    error: HTTPException | None = None
    result = None
    async with system_tx() as db:
        u = await db.one("SELECT * FROM users WHERE email = :e FOR NO KEY UPDATE", e=body.email.lower())
        if not u or not u["is_active"]:
            await audit(db, None, "LOGIN_FAILED", "users", None, {"reason": "unknown"}, client_ip(request), body.email)
            error = HTTPException(401, "Invalid email or password")
        elif error := _locked(u):
            pass
        elif not verify_password(u["password_hash"], body.password):
            await _register_failure(db, u["id"])
            await audit(db, None, "LOGIN_FAILED", "users", u["id"], {"reason": "password"}, client_ip(request), u["email"])
            error = HTTPException(401, "Invalid email or password")
        elif settings.portal == "admin" and u["role"] not in ("SUPER_ADMIN", "HR_MANAGER"):
            await audit(db, None, "LOGIN_DENIED_PORTAL", "users", u["id"], {"role": u["role"]}, client_ip(request), u["email"])
            error = HTTPException(403, "The Admin Portal is restricted to Super Admins and HR Managers")
        elif u["mfa_enabled"]:
            result = {"mfa_required": True, "mfa_token": create_mfa_challenge(u["id"])}
        else:
            result = await _complete_login(db, u, request, response)
    if error:
        raise error
    return result


@router.post("/mfa/verify")
@limiter.limit(AUTH_LIMIT)
async def mfa_verify(request: Request, response: Response, body: MfaVerifyIn):
    _check_origin(request)
    data = decode_token(body.mfa_token, "mfa")
    error, result = None, None
    async with system_tx() as db:
        u = await db.one("SELECT * FROM users WHERE id = :u FOR NO KEY UPDATE", u=int(data["sub"]))
        m = await db.one("SELECT * FROM mfa_secrets WHERE user_id = :u", u=int(data["sub"]))
        code = body.code.strip().upper()
        if not u or not u["is_active"]:
            error = HTTPException(401, "Invalid or expired token")
        elif error := _locked(u):
            pass
        elif m and (await _totp_ok(db, u["id"], m["secret_enc"], code) or await db.exec(
                "UPDATE mfa_secrets SET recovery_code_hashes = array_remove(recovery_code_hashes, :h)"
                " WHERE user_id = :u AND :h = ANY(recovery_code_hashes)", h=sha256(code), u=u["id"]) == 1):
            result = await _complete_login(db, u, request, response)
        else:
            await _register_failure(db, u["id"])
            await audit(db, None, "MFA_FAILED", "users", u["id"], ip=client_ip(request), email=u["email"])
            error = HTTPException(401, "Invalid authentication code")
    if error:
        raise error
    return result


@router.post("/refresh")
@limiter.limit("60/minute")
async def refresh(request: Request, response: Response):
    _check_origin(request)
    token = request.cookies.get(settings.refresh_cookie)
    if not token:  # anonymous session probe on page load: not an error
        return {"authenticated": False}
    error, result = None, None
    async with system_tx() as db:
        try:
            user, new = await rotate_refresh_token(db, token, request.headers.get("user-agent", ""), client_ip(request))
            result = await _session(db, user["id"])
        except HTTPException as e:  # keep the transaction so reuse-revocation commits
            error = e
    if error:
        response.delete_cookie(settings.refresh_cookie, path="/")
        raise error
    _set_cookie(response, new)
    return result


@router.post("/logout")
async def logout(request: Request, response: Response):
    _check_origin(request)
    token = request.cookies.get(settings.refresh_cookie)
    if token:
        async with system_tx() as db:
            await revoke_family(db, token)
    response.delete_cookie(settings.refresh_cookie, path="/")
    return {"ok": True}


@router.get("/me")
async def me(p: Principal = Depends(auth_principal)):
    async with system_tx() as db:
        return await load_profile(db, p.user_id)


@router.post("/password")
@limiter.limit(AUTH_LIMIT)
async def change_password(request: Request, response: Response, body: PasswordIn, p: Principal = Depends(auth_principal)):
    """Re-hashes (Argon2id), clears must_change_password, revokes every refresh-token family of the user on both
    portals and starts a fresh one for this browser (new cookie), so all other sessions end."""
    if problem := password_problem(body.new_password):
        raise HTTPException(400, problem)
    error, result = None, None
    async with system_tx() as db:
        u = await db.one("SELECT id, password_hash, locked_until, is_active FROM users WHERE id = :u FOR NO KEY UPDATE", u=p.user_id)
        if not u or not u["is_active"]:
            error = HTTPException(401, "Account disabled")
        elif error := _locked(u):
            pass
        elif not verify_password(u["password_hash"], body.current_password):
            await _register_failure(db, u["id"])
            await audit(db, p, "PASSWORD_CHANGE_FAILED", "users", u["id"], ip=client_ip(request))
            error = HTTPException(400, "Current password is incorrect")   # not 401: that would trigger refresh-and-retry
        elif verify_password(u["password_hash"], body.new_password):
            error = HTTPException(400, "New password must be different from the current one")
        else:
            await db.exec("UPDATE users SET password_hash = :h, must_change_password = false, failed_logins = 0,"
                          " locked_until = NULL WHERE id = :u", h=hash_password(body.new_password), u=u["id"])
            await db.exec("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = :u AND revoked_at IS NULL", u=u["id"])
            rt = await issue_refresh_token(db, u["id"], ua=request.headers.get("user-agent", ""), ip=client_ip(request))
            await audit(db, p, "PASSWORD_CHANGED", "users", u["id"], ip=client_ip(request))
            result = {"ok": True, **await _session(db, u["id"])}
    if error:
        raise error
    _set_cookie(response, rt)
    return result


@router.post("/mfa/setup")
@limiter.limit(AUTH_LIMIT)
async def mfa_setup(request: Request, p: Principal = Depends(auth_principal), db: DB = Depends(auth_db)):
    if await db.val("SELECT mfa_enabled FROM users WHERE id = :u", u=p.user_id):
        raise HTTPException(409, "MFA is already enabled - disable it first to enrol a new device")
    secret, codes = new_totp_secret(), new_recovery_codes()
    import pyotp
    uri = pyotp.TOTP(secret).provisioning_uri(name=p.email, issuer_name="Creative Genius HRMS")
    img = qrcode.make(uri)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    await db.exec(
        "INSERT INTO mfa_secrets (user_id, secret_enc, recovery_code_hashes) VALUES (:u, :s, :r)"
        " ON CONFLICT (user_id) DO UPDATE SET secret_enc = EXCLUDED.secret_enc,"
        " recovery_code_hashes = EXCLUDED.recovery_code_hashes, confirmed_at = NULL",
        u=p.user_id, s=crypto.encrypt(secret), r=[sha256(c) for c in codes])
    return {"otpauth_uri": uri, "secret": secret, "recovery_codes": codes,
            "qr_png": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()}


@router.post("/mfa/enable")
@limiter.limit(AUTH_LIMIT)
async def mfa_enable(request: Request, body: CodeIn, p: Principal = Depends(auth_principal)):
    """Returns a fresh access token + profile: the new token no longer carries mfa_setup_required."""
    async with system_tx() as db:
        m = await db.one("SELECT secret_enc FROM mfa_secrets WHERE user_id = :u", u=p.user_id)
        ok = bool(m) and await _totp_ok(db, p.user_id, m["secret_enc"], body.code)
        if ok:
            await db.exec("UPDATE mfa_secrets SET confirmed_at = now() WHERE user_id = :u", u=p.user_id)
            await db.exec("UPDATE users SET mfa_enabled = true WHERE id = :u", u=p.user_id)
            await audit(db, p, "MFA_ENABLED", "users", p.user_id)
            result = {"mfa_enabled": True, **await _session(db, p.user_id)}
    if not ok:
        raise HTTPException(400, "Invalid code - check your authenticator app clock")
    return result


@router.post("/mfa/disable")
@limiter.limit(AUTH_LIMIT)
async def mfa_disable(request: Request, body: CodeIn, p: Principal = Depends(auth_principal)):
    """Wrong codes count towards the account lockout, so a stolen access token cannot brute-force MFA off."""
    error = None
    async with system_tx() as db:   # own transaction: the failure counter must commit even though we answer 400
        enforce = await db.val("SELECT (value->>'enforce_mfa')::boolean FROM org_settings WHERE key = 'security'")
        u = await db.one("SELECT id, locked_until FROM users WHERE id = :u FOR NO KEY UPDATE", u=p.user_id)
        m = await db.one("SELECT secret_enc FROM mfa_secrets WHERE user_id = :u", u=p.user_id)
        if enforce:
            error = HTTPException(400, "MFA is mandatory by organisation policy")
        elif error := _locked(u):
            pass
        elif not m or not await _totp_ok(db, p.user_id, m["secret_enc"], body.code):
            await _register_failure(db, p.user_id)
            error = HTTPException(400, "Invalid code")
        else:
            await db.exec("UPDATE users SET mfa_enabled = false WHERE id = :u", u=p.user_id)
            await db.exec("DELETE FROM mfa_secrets WHERE user_id = :u", u=p.user_id)
            await audit(db, p, "MFA_DISABLED", "users", p.user_id)
    if error:
        raise error
    return {"mfa_enabled": False}



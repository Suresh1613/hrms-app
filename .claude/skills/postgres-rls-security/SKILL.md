---
name: postgres-rls-security
description: Security baseline of the CGS HRMS - Argon2id, JWT + HttpOnly rotating refresh tokens with reuse detection, TOTP MFA, PostgreSQL RLS transaction context, Fernet PII encryption, append-only audit, hardening headers/CORS/rate limits, and the read-only NL-to-SQL guard. Use for any auth, data-access, SQL or admin-analytics change.
---

# PostgreSQL RLS & Security

## Authentication
- Passwords: `argon2-cffi` `PasswordHasher()` (Argon2id). 5 failures → 15-min lock. Login/MFA/refresh rate-limited (slowapi).
- Access JWT: HS256, 15 min, claims `sub, emp, role, email, aud=<portal>, typ=access`; separate secrets per backend, so tokens never cross portals. Admin API rejects non-admin roles at login **and** per request.
- Refresh: JWT (refresh secret) in **HttpOnly, SameSite=Lax, Path=/** cookie `cgs_<portal>_rt`; only its **SHA-256** is stored in `refresh_tokens` with a `family_id`. Each refresh marks the row used and issues a new token in the same family. Presenting a used/revoked token ⇒ revoke the whole family + `REFRESH_TOKEN_REUSE` audit.
- TOTP (RFC 6238, `pyotp`, ±1 step): `/auth/mfa/setup` returns QR (data URL) + 8 recovery codes (stored hashed); `/auth/mfa/enable`; login returns `mfa_required + mfa_token` (5-min JWT) → `/auth/mfa/verify`. Org setting `security.enforce_mfa` (Super Admin) forces setup.

## Authorization = FastAPI guard + RLS
- `require_roles(...)` dependency, then `get_db` opens a transaction and runs
  `SELECT set_config('app.current_user_id',…,true), set_config('app.current_employee_id',…,true), set_config('app.current_user_role',…,true)` (≡ `SET LOCAL`).
- Policies (`employee\database\rls_policies.sql`): privileged = `SUPER_ADMIN|HR_MANAGER|SYSTEM`; team tables use `employee_id = ANY((SELECT app_team_ids()))` (InitPlan, evaluated once); payslips/salary/tax/notifications/AI logs are **self-only** even for Team Leads. `FORCE ROW LEVEL SECURITY` everywhere because `cgs_app` owns the tables. No context ⇒ zero rows.
- Never use the `SYSTEM` context for user-driven queries.

## Data protection
- PAN, Aadhaar, bank account: Fernet (AES-128-CBC + HMAC) in `*_enc`; API shows `XXXXXX1234` from `*_last4`. Reveal endpoint is SUPER_ADMIN-only and audited (`PII_REVEALED`). Same Fernet key in both backends.
- `audit_logs` append-only via triggers; log logins, failures, role changes, payroll process/lock/unlock/publish, PII reveal, NL-SQL, AI actions, policy changes.

## Hardening
- CORS: only `http://localhost:5173`, `http://localhost:5174`, credentials on.
- Headers: CSP `default-src 'none'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Cache-Control: no-store`.
- Pydantic v2 models on every body; SQLAlchemy `text()` with bound params only (dynamic column names come from fixed whitelists).

## Read-only NL-to-SQL (`admin\backend\app\core\sqlguard.py`)
1. Reject comments, `;`, DML/DDL keywords outside literals.
2. `sqlglot` parse (postgres): exactly one `SELECT`/set-op; no Insert/Update/Delete/Into/Lock/Copy/Set/Command nodes.
3. Tables ⊆ allow-list `v_department_headcount, v_attendance_daily, v_payroll_aggregates, v_ro_*` (+ CTE names); no other schema.
4. Block functions `pg_*`, `lo_*`, `dblink`, `set_config`, `current_setting`, `*_to_xml`, …
5. Wrap `SELECT * FROM (<sql>) q LIMIT 500`; execute as **`cgs_readonly`** in `SET TRANSACTION READ ONLY` (role default read-only, 5 s timeout), then rollback. Blocked attempts are audited.

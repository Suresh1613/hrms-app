-- Employee-scoped Row-Level Security for cgs_hrms.
-- The API sets, per transaction:  set_config('app.current_user_id' | 'app.current_employee_id' | 'app.current_user_role', ..., true)
-- (equivalent to SET LOCAL). cgs_app owns the tables, so every table uses FORCE ROW LEVEL SECURITY.
--   SUPER_ADMIN / HR_MANAGER / SYSTEM  -> all rows
--   TEAM_LEAD                          -> own + direct/indirect reports (team tables)
--   EMPLOYEE                           -> own rows only
-- Payslips, tax declarations, notifications and AI action logs are always self-only (no manager visibility).

CREATE OR REPLACE FUNCTION app_role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.current_user_role', true), '')
$$;

CREATE OR REPLACE FUNCTION app_employee_id() RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.current_employee_id', true), '')::bigint
$$;

CREATE OR REPLACE FUNCTION app_user_id() RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.current_user_id', true), '')::bigint
$$;

CREATE OR REPLACE FUNCTION app_is_privileged() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(public.app_role() IN ('SUPER_ADMIN', 'HR_MANAGER', 'SYSTEM'), false)
$$;

-- Self + whole reporting subtree. Policies call it as (SELECT app_team_ids()) so it runs once per query.
CREATE OR REPLACE FUNCTION app_team_ids() RETURNS bigint[] LANGUAGE sql STABLE AS $$
  WITH RECURSIVE t AS (
    SELECT id FROM public.employees WHERE id = public.app_employee_id()
    UNION
    SELECT e.id FROM public.employees e JOIN t ON e.manager_id = t.id
  )
  SELECT coalesce(array_agg(id), '{}'::bigint[]) FROM t
$$;

-- ---------- employees: directory readable by any authenticated context; writes self or privileged ----------
ALTER TABLE employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employees_select ON employees;
DROP POLICY IF EXISTS employees_update ON employees;
DROP POLICY IF EXISTS employees_admin ON employees;
CREATE POLICY employees_select ON employees FOR SELECT USING (app_role() IS NOT NULL);
CREATE POLICY employees_update ON employees FOR UPDATE USING (id = app_employee_id()) WITH CHECK (id = app_employee_id());
CREATE POLICY employees_admin ON employees FOR ALL USING (app_is_privileged()) WITH CHECK (app_is_privileged());

-- ---------- team-visible tables ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['attendance_logs','hybrid_rosters','leave_balances','leave_requests','okrs',
                           'expense_claims','lms_enrollments','asset_assignments','onboarding_tasks','comp_off_requests']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_team', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (app_is_privileged() OR employee_id = ANY ((SELECT app_team_ids())::bigint[]))'
      ' WITH CHECK (app_is_privileged() OR employee_id = ANY ((SELECT app_team_ids())::bigint[]))', t || '_team', t);
  END LOOP;
END $$;

-- ---------- self-only tables ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tax_declarations','ai_action_logs','offboarding_cases']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_self', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (app_is_privileged() OR employee_id = app_employee_id())'
      ' WITH CHECK (app_is_privileged() OR employee_id = app_employee_id())', t || '_self', t);
  END LOOP;
END $$;

-- ---------- payslips: employee reads own; only HR/Super Admin/SYSTEM write ----------
ALTER TABLE payslips ENABLE ROW LEVEL SECURITY;
ALTER TABLE payslips FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payslips_self_read ON payslips;
DROP POLICY IF EXISTS payslips_admin ON payslips;
CREATE POLICY payslips_self_read ON payslips FOR SELECT USING (employee_id = app_employee_id());
CREATE POLICY payslips_admin ON payslips FOR ALL USING (app_is_privileged()) WITH CHECK (app_is_privileged());

-- ---------- salary structures: self read, privileged write ----------
ALTER TABLE salary_structures ENABLE ROW LEVEL SECURITY;
ALTER TABLE salary_structures FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS salary_self_read ON salary_structures;
DROP POLICY IF EXISTS salary_admin ON salary_structures;
CREATE POLICY salary_self_read ON salary_structures FOR SELECT USING (employee_id = app_employee_id());
CREATE POLICY salary_admin ON salary_structures FOR ALL USING (app_is_privileged()) WITH CHECK (app_is_privileged());

-- ---------- notifications: anyone may notify anyone; only the recipient reads/updates ----------
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS notifications_insert ON notifications;
DROP POLICY IF EXISTS notifications_owner ON notifications;
CREATE POLICY notifications_insert ON notifications FOR INSERT WITH CHECK (app_role() IS NOT NULL);
CREATE POLICY notifications_owner ON notifications FOR ALL USING (app_is_privileged() OR employee_id = app_employee_id())
  WITH CHECK (app_is_privileged() OR employee_id = app_employee_id());

-- ---------- performance reviews: team visibility + reviews you wrote (peer/360) ----------
ALTER TABLE performance_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE performance_reviews FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reviews_access ON performance_reviews;
CREATE POLICY reviews_access ON performance_reviews FOR ALL
  USING (app_is_privileged() OR employee_id = ANY ((SELECT app_team_ids())::bigint[]) OR reviewer_id = app_employee_id())
  WITH CHECK (app_is_privileged() OR employee_id = ANY ((SELECT app_team_ids())::bigint[]) OR reviewer_id = app_employee_id());

-- ---------- helpdesk: requester/assignee or privileged; team leads see only IT/facilities tickets of their subtree
-- (HR_* tickets can be grievances about the lead). Only requester/assignee/privileged write. Comments follow visibility.
ALTER TABLE helpdesk_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE helpdesk_tickets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tickets_access ON helpdesk_tickets;
DROP POLICY IF EXISTS tickets_read ON helpdesk_tickets;
CREATE POLICY tickets_access ON helpdesk_tickets FOR ALL
  USING (app_is_privileged() OR employee_id = app_employee_id() OR assignee_id = app_employee_id())
  WITH CHECK (app_is_privileged() OR employee_id = app_employee_id() OR assignee_id = app_employee_id());
CREATE POLICY tickets_read ON helpdesk_tickets FOR SELECT
  USING (category IN ('IT_HARDWARE','IT_SOFTWARE','IT_ACCESS','FACILITIES')
         AND employee_id = ANY ((SELECT app_team_ids())::bigint[]));

ALTER TABLE ticket_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_comments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS comments_access ON ticket_comments;
CREATE POLICY comments_access ON ticket_comments FOR ALL
  USING (app_is_privileged() OR (NOT is_internal AND EXISTS (SELECT 1 FROM helpdesk_tickets t WHERE t.id = ticket_id)))
  WITH CHECK (app_is_privileged() OR (NOT is_internal AND author_id = app_employee_id()
              AND EXISTS (SELECT 1 FROM helpdesk_tickets t WHERE t.id = ticket_id
                          AND app_employee_id() IN (t.employee_id, t.assignee_id))));

-- ---------- credentials: own account only; login/refresh/password/MFA-verify/WS checks run as SYSTEM (privileged) ----------
-- users / refresh_tokens: a non-privileged context may only READ its own row (no self-service role, is_active or
-- password_hash change even through a buggy query). mfa_secrets: own row read/write (/auth/mfa/setup enrols as the user).
DO $$
DECLARE t text; col text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','refresh_tokens','mfa_secrets']
  LOOP
    col := CASE WHEN t = 'users' THEN 'id' ELSE 'user_id' END;
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_own', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_own_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_privileged', t);
    IF t = 'mfa_secrets' THEN
      EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (app_is_privileged() OR %I = app_user_id())'
                     ' WITH CHECK (app_is_privileged() OR %I = app_user_id())', t || '_own', t, col, col);
    ELSE
      EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (%I = app_user_id())', t || '_own_read', t, col);
      EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (app_is_privileged()) WITH CHECK (app_is_privileged())',
                     t || '_privileged', t);
    END IF;
  END LOOP;
END $$;

-- ---------- HR-only tables (ATS): HR Manager / Super Admin / SYSTEM ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['candidates','interviews','job_requisitions']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_privileged', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (app_is_privileged()) WITH CHECK (app_is_privileged())', t || '_privileged', t);
  END LOOP;
END $$;

-- ---------- audit log: any authenticated context appends AS ITSELF; only privileged read (append-only trigger blocks the rest) ----------
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS audit_insert ON audit_logs;
DROP POLICY IF EXISTS audit_read ON audit_logs;
CREATE POLICY audit_insert ON audit_logs FOR INSERT WITH CHECK (app_is_privileged() OR actor_user_id = app_user_id());
CREATE POLICY audit_read ON audit_logs FOR SELECT USING (app_is_privileged());

-- ---------- payroll runs: everyone may see that a run is LOCKED/PUBLISHED (payslip visibility joins on it) ----------
ALTER TABLE payroll_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payroll_runs_read ON payroll_runs;
DROP POLICY IF EXISTS payroll_runs_admin ON payroll_runs;
CREATE POLICY payroll_runs_read ON payroll_runs FOR SELECT USING (app_role() IS NOT NULL AND status IN ('LOCKED','PUBLISHED'));
CREATE POLICY payroll_runs_admin ON payroll_runs FOR ALL USING (app_is_privileged()) WITH CHECK (app_is_privileged());

-- ---------- org settings: readable by any authenticated context (MFA policy), written by privileged ----------
ALTER TABLE org_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_settings_read ON org_settings;
DROP POLICY IF EXISTS org_settings_admin ON org_settings;
CREATE POLICY org_settings_read ON org_settings FOR SELECT USING (app_role() IS NOT NULL);
CREATE POLICY org_settings_admin ON org_settings FOR ALL USING (app_is_privileged()) WITH CHECK (app_is_privileged());

-- ---------- narrow cross-employee lookups for non-privileged callers ----------
-- cgs_app owns the tables but is NOBYPASSRLS (FORCE RLS), so these switch the RLS context to SYSTEM only while
-- they run and restore it before returning (a function-level SET on app.* needs superuser on PG17). On error the
-- transaction / savepoint aborts and the GUC change is rolled back with it. The caller learns a boolean / a role,
-- never other employees' rows.
CREATE OR REPLACE FUNCTION public.expense_receipt_seen(h text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE prev text := current_setting('app.current_user_role', true); seen boolean;
BEGIN
  PERFORM set_config('app.current_user_role', 'SYSTEM', true);
  SELECT EXISTS (SELECT 1 FROM public.expense_claims WHERE receipt_hash = h AND status <> 'REJECTED') INTO seen;
  PERFORM set_config('app.current_user_role', coalesce(prev, ''), true);
  RETURN seen;
END $$;
REVOKE ALL ON FUNCTION public.expense_receipt_seen(text) FROM PUBLIC;

-- Portal role per employee for the directory (users itself is own-row only).
CREATE OR REPLACE FUNCTION public.app_employee_roles() RETURNS TABLE (employee_id bigint, role text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE prev text := current_setting('app.current_user_role', true);
BEGIN
  PERFORM set_config('app.current_user_role', 'SYSTEM', true);
  RETURN QUERY SELECT u.employee_id, u.role FROM public.users u;
  PERFORM set_config('app.current_user_role', coalesce(prev, ''), true);
END $$;
REVOKE ALL ON FUNCTION public.app_employee_roles() FROM PUBLIC;

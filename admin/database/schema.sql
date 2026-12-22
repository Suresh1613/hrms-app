-- Creative Genius Solutions HRMS — core normalized schema (applied by alembic revision 0001)
-- Statement separator for the migration runner: a ';' at end of line (outside $$ blocks).

CREATE TABLE roles (
  code        TEXT PRIMARY KEY CHECK (code IN ('SUPER_ADMIN','HR_MANAGER','TEAM_LEAD','EMPLOYEE')),
  name        TEXT NOT NULL,
  rank        SMALLINT NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE departments (
  id               SERIAL PRIMARY KEY,
  code             TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL UNIQUE,
  head_employee_id BIGINT,
  cost_center      TEXT,
  location         TEXT
);

CREATE TABLE employees (
  id               BIGSERIAL PRIMARY KEY,
  emp_code         TEXT NOT NULL UNIQUE CHECK (emp_code ~ '^CGS-[0-9]{4}$'),
  first_name       TEXT NOT NULL,
  last_name        TEXT NOT NULL,
  full_name        TEXT GENERATED ALWAYS AS (first_name || ' ' || last_name) STORED,
  email            TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  phone            TEXT,
  gender           TEXT CHECK (gender IN ('M','F','O')),
  date_of_birth    DATE,
  department_id    INT NOT NULL REFERENCES departments(id),
  designation      TEXT NOT NULL,
  grade            TEXT NOT NULL,
  manager_id       BIGINT REFERENCES employees(id),
  work_mode        TEXT NOT NULL DEFAULT 'HYBRID' CHECK (work_mode IN ('WFH','HYBRID','OFFICE')),
  location         TEXT NOT NULL,
  date_of_joining  DATE NOT NULL,
  date_of_exit     DATE,
  status           TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ONBOARDING','ACTIVE','NOTICE','EXITED')),
  skills           TEXT[] NOT NULL DEFAULT '{}',
  ctc_annual       NUMERIC(12,2) NOT NULL CHECK (ctc_annual > 0),
  tax_regime       TEXT NOT NULL DEFAULT 'NEW' CHECK (tax_regime IN ('OLD','NEW')),
  -- PII: Fernet ciphertext only; *_last4 kept for masked display (XXXXXX1234)
  pan_enc          TEXT,
  aadhaar_enc      TEXT,
  bank_account_enc TEXT,
  pan_last4        TEXT,
  aadhaar_last4    TEXT,
  bank_last4       TEXT,
  bank_ifsc        TEXT,
  uan              TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE departments ADD CONSTRAINT departments_head_fk FOREIGN KEY (head_employee_id) REFERENCES employees(id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE users (
  id             BIGSERIAL PRIMARY KEY,
  employee_id    BIGINT NOT NULL UNIQUE REFERENCES employees(id) ON DELETE CASCADE,
  email          TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL REFERENCES roles(code),
  is_active      BOOLEAN NOT NULL DEFAULT true,
  mfa_enabled    BOOLEAN NOT NULL DEFAULT false,
  failed_logins  INT NOT NULL DEFAULT 0,
  locked_until   TIMESTAMPTZ,
  last_login_at  TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE refresh_tokens (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id   UUID NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE,
  portal      TEXT NOT NULL CHECK (portal IN ('employee','admin')),
  issued_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  revoked_at  TIMESTAMPTZ,
  user_agent  TEXT,
  ip          TEXT
);

CREATE TABLE mfa_secrets (
  user_id             BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_enc          TEXT NOT NULL,
  recovery_code_hashes TEXT[] NOT NULL DEFAULT '{}',
  confirmed_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE org_settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_by BIGINT REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE attendance_logs (
  id                    BIGSERIAL PRIMARY KEY,
  employee_id           BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  work_date             DATE NOT NULL,
  check_in              TIMESTAMPTZ,
  check_out             TIMESTAMPTZ,
  work_mode             TEXT NOT NULL DEFAULT 'OFFICE' CHECK (work_mode IN ('OFFICE','WFH')),
  status                TEXT NOT NULL DEFAULT 'PRESENT' CHECK (status IN ('PRESENT','HALF_DAY','ABSENT','ON_LEAVE','HOLIDAY')),
  is_late               BOOLEAN NOT NULL DEFAULT false,
  late_minutes          INT NOT NULL DEFAULT 0,
  worked_minutes        INT NOT NULL DEFAULT 0,
  overtime_minutes      INT NOT NULL DEFAULT 0,
  source                TEXT NOT NULL DEFAULT 'WEB' CHECK (source IN ('WEB','FACE_ID','REGULARIZED','SEED')),
  face_verified         BOOLEAN NOT NULL DEFAULT false,
  regularization_status TEXT CHECK (regularization_status IN ('PENDING','APPROVED','REJECTED')),
  regularization_reason TEXT,
  requested_check_in    TIMESTAMPTZ,
  requested_check_out   TIMESTAMPTZ,
  UNIQUE (employee_id, work_date)
);

CREATE TABLE hybrid_rosters (
  id          BIGSERIAL PRIMARY KEY,
  employee_id BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  week_start  DATE NOT NULL CHECK (EXTRACT(ISODOW FROM week_start) = 1),
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 4),
  mode        TEXT NOT NULL CHECK (mode IN ('OFFICE','WFH')),
  desk_code   TEXT,
  UNIQUE (employee_id, week_start, day_of_week)
);

CREATE TABLE leave_types (
  code              TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  annual_quota      NUMERIC(5,1) NOT NULL,
  carry_forward     BOOLEAN NOT NULL DEFAULT false,
  requires_document BOOLEAN NOT NULL DEFAULT false,
  color             TEXT NOT NULL
);

CREATE TABLE leave_balances (
  id          BIGSERIAL PRIMARY KEY,
  employee_id BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type  TEXT NOT NULL REFERENCES leave_types(code),
  year        INT NOT NULL,
  entitled    NUMERIC(5,1) NOT NULL DEFAULT 0,
  used        NUMERIC(5,1) NOT NULL DEFAULT 0,
  pending     NUMERIC(5,1) NOT NULL DEFAULT 0,
  UNIQUE (employee_id, leave_type, year)
);

CREATE TABLE leave_requests (
  id             BIGSERIAL PRIMARY KEY,
  employee_id    BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type     TEXT NOT NULL REFERENCES leave_types(code),
  start_date     DATE NOT NULL,
  end_date       DATE NOT NULL,
  days           NUMERIC(5,1) NOT NULL CHECK (days > 0),
  half_day       BOOLEAN NOT NULL DEFAULT false,
  reason         TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'PENDING_TL' CHECK (status IN ('PENDING_TL','PENDING_HR','APPROVED','REJECTED','CANCELLED')),
  tl_approver_id BIGINT REFERENCES employees(id),
  tl_action_at   TIMESTAMPTZ,
  tl_comment     TEXT,
  hr_approver_id BIGINT REFERENCES employees(id),
  hr_action_at   TIMESTAMPTZ,
  hr_comment     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

CREATE TABLE holidays (
  id           SERIAL PRIMARY KEY,
  holiday_date DATE NOT NULL,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('NATIONAL','RESTRICTED')),
  UNIQUE (holiday_date, name)
);

CREATE TABLE salary_structures (
  id                       BIGSERIAL PRIMARY KEY,
  employee_id              BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  effective_from           DATE NOT NULL,
  ctc_annual               NUMERIC(12,2) NOT NULL,
  basic_monthly            NUMERIC(12,2) NOT NULL,
  hra_monthly              NUMERIC(12,2) NOT NULL,
  special_monthly          NUMERIC(12,2) NOT NULL,
  employer_pf_monthly      NUMERIC(12,2) NOT NULL,
  gratuity_monthly         NUMERIC(12,2) NOT NULL,
  performance_bonus_annual NUMERIC(12,2) NOT NULL DEFAULT 0,
  is_current               BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE payroll_runs (
  id               BIGSERIAL PRIMARY KEY,
  period_month     DATE NOT NULL UNIQUE CHECK (EXTRACT(DAY FROM period_month) = 1),
  status           TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PROCESSED','LOCKED','PUBLISHED')),
  employee_count   INT NOT NULL DEFAULT 0,
  total_gross      NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_deductions NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_net        NUMERIC(14,2) NOT NULL DEFAULT 0,
  anomaly_report   JSONB,
  processed_at     TIMESTAMPTZ,
  locked_at        TIMESTAMPTZ,
  locked_by        BIGINT REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE payslips (
  id                BIGSERIAL PRIMARY KEY,
  payroll_run_id    BIGINT NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id       BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period_month      DATE NOT NULL,
  working_days      INT NOT NULL,
  paid_days         NUMERIC(4,1) NOT NULL,
  lop_days          NUMERIC(4,1) NOT NULL DEFAULT 0,
  basic             NUMERIC(12,2) NOT NULL,
  hra               NUMERIC(12,2) NOT NULL,
  special_allowance NUMERIC(12,2) NOT NULL,
  performance_bonus NUMERIC(12,2) NOT NULL DEFAULT 0,
  reimbursements    NUMERIC(12,2) NOT NULL DEFAULT 0,
  gross             NUMERIC(12,2) NOT NULL,
  epf_employee      NUMERIC(12,2) NOT NULL,
  epf_employer      NUMERIC(12,2) NOT NULL,
  esi_employee      NUMERIC(12,2) NOT NULL,
  esi_employer      NUMERIC(12,2) NOT NULL,
  professional_tax  NUMERIC(12,2) NOT NULL,
  tds               NUMERIC(12,2) NOT NULL,
  total_deductions  NUMERIC(12,2) NOT NULL,
  net_pay           NUMERIC(12,2) NOT NULL,
  gratuity_accrual  NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_regime        TEXT NOT NULL CHECK (tax_regime IN ('OLD','NEW')),
  breakdown         JSONB NOT NULL DEFAULT '{}',
  UNIQUE (payroll_run_id, employee_id)
);

CREATE TABLE tax_declarations (
  id                  BIGSERIAL PRIMARY KEY,
  employee_id         BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  fiscal_year         TEXT NOT NULL CHECK (fiscal_year ~ '^[0-9]{4}-[0-9]{2}$'),
  regime              TEXT NOT NULL DEFAULT 'NEW' CHECK (regime IN ('OLD','NEW')),
  sec_80c             NUMERIC(12,2) NOT NULL DEFAULT 0,
  sec_80d             NUMERIC(12,2) NOT NULL DEFAULT 0,
  rent_paid_annual    NUMERIC(12,2) NOT NULL DEFAULT 0,
  home_loan_interest  NUMERIC(12,2) NOT NULL DEFAULT 0,
  nps_80ccd1b         NUMERIC(12,2) NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('DRAFT','SUBMITTED','VERIFIED')),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, fiscal_year)
);

CREATE TABLE job_requisitions (
  id                BIGSERIAL PRIMARY KEY,
  title             TEXT NOT NULL,
  department_id     INT NOT NULL REFERENCES departments(id),
  location          TEXT NOT NULL,
  work_mode         TEXT NOT NULL DEFAULT 'HYBRID' CHECK (work_mode IN ('WFH','HYBRID','OFFICE')),
  openings          INT NOT NULL DEFAULT 1 CHECK (openings > 0),
  min_experience    INT NOT NULL DEFAULT 0,
  max_experience    INT NOT NULL DEFAULT 5,
  skills            TEXT[] NOT NULL DEFAULT '{}',
  description       TEXT NOT NULL,
  budget_ctc_max    NUMERIC(12,2),
  status            TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ON_HOLD','CLOSED')),
  hiring_manager_id BIGINT REFERENCES employees(id),
  created_by        BIGINT REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE candidates (
  id               BIGSERIAL PRIMARY KEY,
  requisition_id   BIGINT NOT NULL REFERENCES job_requisitions(id) ON DELETE CASCADE,
  full_name        TEXT NOT NULL,
  email            TEXT NOT NULL,
  phone            TEXT,
  current_company  TEXT,
  experience_years NUMERIC(4,1) NOT NULL DEFAULT 0,
  current_ctc      NUMERIC(12,2),
  expected_ctc     NUMERIC(12,2),
  notice_days      INT,
  skills           TEXT[] NOT NULL DEFAULT '{}',
  resume_text      TEXT,
  stage            TEXT NOT NULL DEFAULT 'APPLIED' CHECK (stage IN ('APPLIED','SCREENING','TECHNICAL','HR_ROUND','OFFER','HIRED','REJECTED')),
  fit_score        INT CHECK (fit_score BETWEEN 0 AND 100),
  ai_analysis      JSONB,
  source           TEXT NOT NULL DEFAULT 'CAREERS_PAGE',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE interviews (
  id             BIGSERIAL PRIMARY KEY,
  candidate_id   BIGINT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  round          TEXT NOT NULL,
  scheduled_at   TIMESTAMPTZ NOT NULL,
  interviewer_id BIGINT REFERENCES employees(id),
  mode           TEXT NOT NULL DEFAULT 'VIDEO' CHECK (mode IN ('VIDEO','IN_PERSON')),
  meeting_link   TEXT,
  status         TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','COMPLETED','CANCELLED')),
  rating         INT CHECK (rating BETWEEN 1 AND 5),
  feedback       TEXT
);

CREATE TABLE onboarding_tasks (
  id           BIGSERIAL PRIMARY KEY,
  employee_id  BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  category     TEXT NOT NULL CHECK (category IN ('PRE_JOINING','KYC','IT_ASSET','ORIENTATION')),
  owner_team   TEXT NOT NULL CHECK (owner_team IN ('HR','IT','MANAGER','EMPLOYEE')),
  due_date     DATE NOT NULL,
  status       TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','IN_PROGRESS','DONE','VERIFIED')),
  completed_at TIMESTAMPTZ,
  notes        TEXT
);

CREATE TABLE offboarding_cases (
  id               BIGSERIAL PRIMARY KEY,
  employee_id      BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  resignation_date DATE NOT NULL,
  last_working_day DATE NOT NULL,
  reason           TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','APPROVED','CLEARANCE','FNF_PENDING','CLOSED')),
  exit_interview   JSONB,
  clearance        JSONB NOT NULL DEFAULT '{"manager":false,"it":false,"finance":false,"hr":false}',
  fnf              JSONB,
  fnf_amount       NUMERIC(12,2),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE okr_cycles (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  start_date DATE NOT NULL,
  end_date   DATE NOT NULL,
  status     TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PLANNED','ACTIVE','CLOSED'))
);

CREATE TABLE okrs (
  id          BIGSERIAL PRIMARY KEY,
  cycle_id    INT NOT NULL REFERENCES okr_cycles(id) ON DELETE CASCADE,
  employee_id BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  objective   TEXT NOT NULL,
  key_results JSONB NOT NULL DEFAULT '[]',
  weight      INT NOT NULL DEFAULT 25 CHECK (weight BETWEEN 1 AND 100),
  progress    NUMERIC(5,1) NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  status      TEXT NOT NULL DEFAULT 'ON_TRACK' CHECK (status IN ('ON_TRACK','AT_RISK','OFF_TRACK','DONE')),
  due_date    DATE NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE performance_reviews (
  id                       BIGSERIAL PRIMARY KEY,
  cycle_id                 INT NOT NULL REFERENCES okr_cycles(id) ON DELETE CASCADE,
  employee_id              BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  reviewer_id              BIGINT NOT NULL REFERENCES employees(id),
  review_type              TEXT NOT NULL CHECK (review_type IN ('SELF','MANAGER','PEER')),
  rating                   NUMERIC(2,1) CHECK (rating BETWEEN 1 AND 5),
  strengths                TEXT,
  improvements             TEXT,
  comments                 TEXT,
  increment_recommendation NUMERIC(4,1),
  status                   TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('DRAFT','SUBMITTED')),
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (cycle_id, employee_id, reviewer_id, review_type)
);

CREATE TABLE expense_claims (
  id             BIGSERIAL PRIMARY KEY,
  employee_id    BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  category       TEXT NOT NULL CHECK (category IN ('TRAVEL','INTERNET','WFH_EQUIPMENT','CLIENT_MEAL')),
  merchant       TEXT NOT NULL,
  gstin          TEXT,
  invoice_date   DATE NOT NULL,
  amount         NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  description    TEXT,
  receipt_hash   TEXT,
  ocr_data       JSONB,
  policy_flags   TEXT[] NOT NULL DEFAULT '{}',
  status         TEXT NOT NULL DEFAULT 'PENDING_TL' CHECK (status IN ('PENDING_TL','PENDING_FINANCE','APPROVED','REJECTED','REIMBURSED')),
  approver_id    BIGINT REFERENCES employees(id),
  approved_at    TIMESTAMPTZ,
  payroll_run_id BIGINT REFERENCES payroll_runs(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE it_assets (
  id             BIGSERIAL PRIMARY KEY,
  asset_tag      TEXT NOT NULL UNIQUE,
  asset_type     TEXT NOT NULL CHECK (asset_type IN ('LAPTOP','MONITOR','PERIPHERAL','LICENSE','PHONE')),
  brand          TEXT NOT NULL,
  model          TEXT NOT NULL,
  serial_number  TEXT NOT NULL UNIQUE,
  purchase_date  DATE NOT NULL,
  purchase_cost  NUMERIC(12,2) NOT NULL,
  warranty_until DATE,
  status         TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','ASSIGNED','IN_REPAIR','RETIRED')),
  repair_status  TEXT,
  notes          TEXT
);

CREATE TABLE asset_assignments (
  id            BIGSERIAL PRIMARY KEY,
  asset_id      BIGINT NOT NULL REFERENCES it_assets(id) ON DELETE CASCADE,
  employee_id   BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  assigned_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  returned_at   TIMESTAMPTZ,
  condition_out TEXT NOT NULL DEFAULT 'GOOD',
  condition_in  TEXT,
  notes         TEXT
);

CREATE TABLE helpdesk_tickets (
  id          BIGSERIAL PRIMARY KEY,
  ticket_no   TEXT NOT NULL UNIQUE,
  employee_id BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  category    TEXT NOT NULL CHECK (category IN ('IT_HARDWARE','IT_SOFTWARE','IT_ACCESS','HR_PAYROLL','HR_LEAVE','HR_POLICY','FACILITIES')),
  team        TEXT NOT NULL CHECK (team IN ('IT','HR')),
  priority    TEXT NOT NULL DEFAULT 'P3' CHECK (priority IN ('P1','P2','P3','P4')),
  subject     TEXT NOT NULL,
  description TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','WAITING','RESOLVED','CLOSED')),
  assignee_id BIGINT REFERENCES employees(id),
  sla_due_at  TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ,
  ai_triage   JSONB,
  sentiment   TEXT CHECK (sentiment IN ('POSITIVE','NEUTRAL','NEGATIVE')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ticket_comments (
  id          BIGSERIAL PRIMARY KEY,
  ticket_id   BIGINT NOT NULL REFERENCES helpdesk_tickets(id) ON DELETE CASCADE,
  author_id   BIGINT NOT NULL REFERENCES employees(id),
  body        TEXT NOT NULL,
  is_internal BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE lms_courses (
  id             SERIAL PRIMARY KEY,
  code           TEXT NOT NULL UNIQUE,
  title          TEXT NOT NULL,
  track          TEXT NOT NULL CHECK (track IN ('CLOUD','PYTHON','REACT_TS','AI_ML','SECURITY','POSH')),
  level          TEXT NOT NULL CHECK (level IN ('BEGINNER','INTERMEDIATE','ADVANCED')),
  duration_hours INT NOT NULL,
  description    TEXT NOT NULL,
  skills         TEXT[] NOT NULL DEFAULT '{}',
  mandatory      BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE lms_enrollments (
  id             BIGSERIAL PRIMARY KEY,
  course_id      INT NOT NULL REFERENCES lms_courses(id) ON DELETE CASCADE,
  employee_id    BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  progress       INT NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  status         TEXT NOT NULL DEFAULT 'ENROLLED' CHECK (status IN ('ENROLLED','IN_PROGRESS','COMPLETED')),
  enrolled_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at   TIMESTAMPTZ,
  certificate_no TEXT,
  UNIQUE (course_id, employee_id)
);

CREATE TABLE hr_policies (
  id             SERIAL PRIMARY KEY,
  code           TEXT NOT NULL UNIQUE,
  title          TEXT NOT NULL,
  category       TEXT NOT NULL,
  version        TEXT NOT NULL DEFAULT '1.0',
  content        TEXT NOT NULL,
  effective_from DATE NOT NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE policy_chunks (
  id              BIGSERIAL PRIMARY KEY,
  policy_id       INT NOT NULL REFERENCES hr_policies(id) ON DELETE CASCADE,
  chunk_index     INT NOT NULL,
  section         TEXT NOT NULL,
  content         TEXT NOT NULL,
  embedding       DOUBLE PRECISION[] NOT NULL,
  embedding_model TEXT NOT NULL,
  UNIQUE (policy_id, chunk_index)
);

CREATE TABLE notifications (
  id          BIGSERIAL PRIMARY KEY,
  employee_id BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'INFO',
  link        TEXT,
  is_read     BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ai_action_logs (
  id          BIGSERIAL PRIMARY KEY,
  employee_id BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  portal      TEXT NOT NULL CHECK (portal IN ('employee','admin')),
  tool_name   TEXT NOT NULL,
  args        JSONB NOT NULL DEFAULT '{}',
  summary     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','EXECUTED','CANCELLED','FAILED')),
  result      JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  executed_at TIMESTAMPTZ
);

CREATE TABLE audit_logs (
  id            BIGSERIAL PRIMARY KEY,
  occurred_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_user_id BIGINT,
  actor_email   TEXT,
  portal        TEXT,
  action        TEXT NOT NULL,
  entity        TEXT,
  entity_id     TEXT,
  ip            TEXT,
  details       JSONB NOT NULL DEFAULT '{}'
);

-- audit_logs is append-only: block UPDATE/DELETE/TRUNCATE for everyone, including the owner.
CREATE FUNCTION audit_logs_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END $$;

CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_logs_append_only();

CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_append_only();

-- RAG cosine similarity (works without pgvector).
CREATE FUNCTION cgs_cosine_similarity(a DOUBLE PRECISION[], b DOUBLE PRECISION[]) RETURNS DOUBLE PRECISION
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN norm_a = 0 OR norm_b = 0 THEN 0 ELSE dot / (norm_a * norm_b) END
  FROM (
    SELECT sum(x * y) AS dot, sqrt(sum(x * x)) AS norm_a, sqrt(sum(y * y)) AS norm_b
    FROM unnest(a, b) AS t(x, y)
  ) s
$$;

-- If pgvector is installed, mirror embeddings into a native vector column for <=> search.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    EXECUTE 'ALTER TABLE policy_chunks ADD COLUMN embedding_vec vector GENERATED ALWAYS AS (embedding::vector) STORED';
  END IF;
END $$;

INSERT INTO roles (code, name, rank, description) VALUES
  ('SUPER_ADMIN','Super Admin',4,'Unrestricted governance, security, payroll finalization, role assignment'),
  ('HR_MANAGER','HR Manager',3,'Full employee lifecycle, payroll runs, ATS, policies, HR analytics'),
  ('TEAM_LEAD','Team Lead',2,'Own profile + reporting team approvals, rosters, OKR reviews'),
  ('EMPLOYEE','Employee',1,'Strict self-service');

INSERT INTO leave_types (code, name, annual_quota, carry_forward, requires_document, color) VALUES
  ('CL','Casual Leave',12,false,false,'#22D3EE'),
  ('SL','Sick Leave',10,false,true,'#FB7185'),
  ('EL','Earned / Privilege Leave',18,true,false,'#34D399'),
  ('CO','Comp-Off',0,false,false,'#FBBF24'),
  ('PL','Parental Leave',182,false,true,'#818CF8'),
  ('OH','Optional Holiday',2,false,false,'#A78BFA');

INSERT INTO org_settings (key, value) VALUES
  ('security', '{"enforce_mfa": false, "session_idle_minutes": 30}'),
  ('shift', '{"start": "10:00", "end": "19:00", "grace_minutes": 15, "timezone": "Asia/Kolkata"}'),
  ('statutory', '{"pf_rate": 0.12, "pf_wage_ceiling": 15000, "esi_threshold": 21000, "esi_employee_rate": 0.0075, "esi_employer_rate": 0.0325, "pt_state": "Karnataka"}');

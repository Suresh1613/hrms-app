-- Composite / partial indexes tuned for 1,000+ employees and high-volume attendance & payroll reads.
CREATE EXTENSION IF NOT EXISTS pg_trgm;  -- trusted extension: database owner may create it

CREATE INDEX IF NOT EXISTS ix_employees_manager ON employees (manager_id);
CREATE INDEX IF NOT EXISTS ix_employees_dept_status ON employees (department_id, status);
CREATE INDEX IF NOT EXISTS ix_employees_work_mode ON employees (work_mode, location);
CREATE INDEX IF NOT EXISTS ix_employees_name_trgm ON employees USING gin (full_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS ix_employees_skills ON employees USING gin (skills);

CREATE INDEX IF NOT EXISTS ix_attendance_date ON attendance_logs (work_date, work_mode);
CREATE INDEX IF NOT EXISTS ix_attendance_emp_date ON attendance_logs (employee_id, work_date DESC) INCLUDE (check_in, check_out, is_late, overtime_minutes);
CREATE INDEX IF NOT EXISTS ix_attendance_regularization ON attendance_logs (regularization_status) WHERE regularization_status = 'PENDING';
CREATE INDEX IF NOT EXISTS ix_rosters_week ON hybrid_rosters (week_start, day_of_week, mode);

CREATE INDEX IF NOT EXISTS ix_leave_req_emp ON leave_requests (employee_id, start_date DESC);
CREATE INDEX IF NOT EXISTS ix_leave_req_status ON leave_requests (status, start_date) WHERE status IN ('PENDING_TL', 'PENDING_HR');
CREATE INDEX IF NOT EXISTS ix_leave_req_dates ON leave_requests (start_date, end_date) WHERE status = 'APPROVED';

CREATE INDEX IF NOT EXISTS ix_payslips_emp_period ON payslips (employee_id, period_month DESC);
CREATE INDEX IF NOT EXISTS ix_payslips_period ON payslips (period_month);
CREATE INDEX IF NOT EXISTS ix_salary_current ON salary_structures (employee_id) WHERE is_current;

CREATE INDEX IF NOT EXISTS ix_expenses_emp ON expense_claims (employee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_expenses_status ON expense_claims (status, created_at);
CREATE INDEX IF NOT EXISTS ix_expenses_receipt ON expense_claims (receipt_hash) WHERE receipt_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_tickets_status_sla ON helpdesk_tickets (status, sla_due_at);
CREATE INDEX IF NOT EXISTS ix_tickets_emp ON helpdesk_tickets (employee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_ticket_comments ON ticket_comments (ticket_id, created_at);

CREATE INDEX IF NOT EXISTS ix_okrs_emp_cycle ON okrs (employee_id, cycle_id);
CREATE INDEX IF NOT EXISTS ix_reviews_emp_cycle ON performance_reviews (employee_id, cycle_id);
CREATE INDEX IF NOT EXISTS ix_lms_enroll_emp ON lms_enrollments (employee_id, status);
CREATE INDEX IF NOT EXISTS ix_asset_assign_open ON asset_assignments (employee_id) WHERE returned_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_notifications_emp ON notifications (employee_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_refresh_family ON refresh_tokens (family_id);
CREATE INDEX IF NOT EXISTS ix_audit_time ON audit_logs (occurred_at DESC);
CREATE INDEX IF NOT EXISTS ix_candidates_req_stage ON candidates (requisition_id, stage);
CREATE INDEX IF NOT EXISTS ix_ai_actions_emp ON ai_action_logs (employee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_policy_chunks_fts ON policy_chunks USING gin (to_tsvector('english', content));

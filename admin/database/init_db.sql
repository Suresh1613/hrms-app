-- Creative Genius Solutions HRMS — bootstrap (run ONCE as the postgres superuser via setup-db.ps1)
-- Creates roles + database. Everything else runs as cgs_app (non-superuser, so RLS applies).
\set ON_ERROR_STOP on

-- Role passwords are never stored here: setup-db.ps1 / reset-postgres-password.ps1 read them from admin\backend\.env
-- (DATABASE_URL / READONLY_DATABASE_URL) and pass them as psql variables. Re-running re-syncs the roles to .env.
\if :{?app_pass}
\else
  \echo 'init_db.sql needs the app_pass / ro_pass psql variables - run it through setup-db.ps1'
  SELECT 1 / 0 AS missing_role_passwords;   -- ON_ERROR_STOP turns this into a non-zero exit
\endif
SELECT 'CREATE ROLE cgs_app LOGIN NOSUPERUSER NOCREATEROLE NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cgs_app')\gexec
SELECT 'CREATE ROLE cgs_readonly LOGIN NOSUPERUSER NOCREATEROLE NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cgs_readonly')\gexec
SELECT format('ALTER ROLE cgs_app PASSWORD %L', :'app_pass')\gexec
SELECT format('ALTER ROLE cgs_readonly PASSWORD %L', :'ro_pass')\gexec

SELECT 'CREATE DATABASE cgs_hrms OWNER cgs_app ENCODING ''UTF8'' TEMPLATE template0'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'cgs_hrms')\gexec

ALTER DATABASE cgs_hrms SET timezone = 'Asia/Kolkata';
-- Read-only analytics role: can never write, and long queries die fast.
ALTER ROLE cgs_readonly SET default_transaction_read_only = on;
ALTER ROLE cgs_readonly SET statement_timeout = '5s';

\c cgs_hrms

-- pgvector is optional: the app falls back to DOUBLE PRECISION[] + a SQL cosine function.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS vector;
  RAISE NOTICE 'pgvector enabled';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pgvector not installed on this server - using DOUBLE PRECISION[] fallback';
END $$;

-- PG14 leaves public owned by the bootstrap superuser (PG15+: pg_database_owner = cgs_app). Hand it to cgs_app so the
-- migrations (run as cgs_app) can still create objects after CREATE is revoked from PUBLIC.
ALTER SCHEMA public OWNER TO cgs_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO cgs_readonly;
GRANT CONNECT ON DATABASE cgs_hrms TO cgs_readonly;

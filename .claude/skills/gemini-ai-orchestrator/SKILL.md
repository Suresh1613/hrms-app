---
name: gemini-ai-orchestrator
description: Conventions for all AI in the CGS HRMS - official google-genai SDK usage, streaming over WebSockets, function calling with human-in-the-loop confirmation, policy RAG, vision OCR, voice, and the mandatory no-key fallback. Use when adding or changing any /ai endpoint, Copilot tool, or AI-powered screen.
---

# Gemini AI Orchestrator

## SDK (google-genai)
- Single wrapper: `app\core\ai.py`. Never import `google.genai` elsewhere.
- `generate(prompt, system, pro, json_mode, images)` → `str | None`; `generate_json(...)` → parsed JSON or `None`; `embed(texts)`; `agent_stream(message, history, system, tools)`.
- Async client: `client.aio.models.generate_content(...)`, `generate_content_stream(...)`, `embed_content(...)`.
- Models from `.env`: flash for chat/triage/OCR, pro (`pro=True`) for SQL generation, anomaly narratives, resume screening, retention plans.
- **Every call returns `None` on missing key or API error** → caller MUST provide a deterministic fallback and return `ai_mode: "gemini" | "fallback"`. UI shows `<AiBadge>` and the global "add GEMINI_API_KEY" banner (`/ai/status`).

## Function calling + human-in-the-loop (`app\core\agent.py`)
- Tools declared once in `TOOLS` (JSON schema, `state` flag). Employee: apply_leave, regularize_attendance, submit_expense, file_helpdesk_ticket, update_hybrid_schedule, navigate. Admin: generate_letter, schedule_interview, create_job_requisition, file_helpdesk_ticket, navigate.
- `automatic_function_calling=disable=True`. A state-changing call **never writes**: it inserts `ai_action_logs(status='PENDING')` and emits `{type:'confirmation', action_id, tool, args, summary}`.
- Only `POST …/ai/actions/{id}/confirm` executes, via the backend's `EXECUTORS` map, which reuse the same service functions as the REST endpoints (`core\services.py`) → same validation, RLS, notifications, audit (`AI_ACTION_EXECUTED`).
- `fallback_intent()` reproduces the same events without a key (regex intents + date parsing: today/tomorrow/weekday/ISO/"20 Dec").

## Streaming
- WebSocket `/ws/employee|/ws/admin?token=<JWT>`; client sends `{type:'chat', message, history, request_id}`; server streams `meta → token* | confirmation | navigate → done`, each tagged with `request_id`. HTTP `POST /ai/chat` returns the collected form.
- Real-time fan-out uses PostgreSQL `pg_notify('cgs_events')` (delivered on COMMIT) + a LISTEN task in each API.

## RAG (`app\core\rag.py`)
- `policy_chunks` split on `## ` headings (≤1,100 chars), embedded with Gemini or the local 256-d hashed embedding (`local-hash-256`) — query with the same model the chunks were stored with.
- Similarity: pgvector `<=>` if installed, else `cgs_cosine_similarity(double precision[], double precision[])`, else PostgreSQL FTS.
- Answers must cite `[Policy § Section]`; system prompt forbids answering outside excerpts.

## Multimodal
- Vision: `Part.from_bytes` for receipts (merchant, GSTIN, invoice_date, amount, category), resumes (profile JSON), Face-ID liveness. Images are processed in memory, never stored.
- Voice: browser Web Speech API (`SpeechRecognition` en-IN + `speechSynthesis`) in `components\Copilot.tsx`; no server audio.

## Safety
- Rate limit AI routes (`AI_LIMIT`). Prompts include only the caller's RLS-visible data. NL-to-SQL goes through `core\sqlguard.py` (see postgres-rls-security skill).

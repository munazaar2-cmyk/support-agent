# Security notes — API keys and the tool API

Step 10 of `docs/MVP_MASTER_PLAN.md`. This document covers how API keys are
generated, stored and used, and the rules the HTTP tool API and MCP server
enforce.

## Key format and storage

- Keys look like `sa_live_<prefix8>_<secret>`:
  - `prefix8` — 8 random base32 characters. Public: used for database lookup
    and shown in lists and logs.
  - `secret` — 32 random bytes, base64url (43 chars). The only secret part.
- Only `SHA-256(full key)` is stored (`app.api_keys.key_hash`, `bytea`). The
  full key is returned **exactly once** at creation and is never logged,
  never stored anywhere else, and never returned by list endpoints.
- A fast hash is acceptable here because keys are high-entropy random
  secrets (256 bits), not user-chosen passwords: there is no dictionary or
  low-entropy input to attack, so a slow KDF would add cost without adding
  meaningful protection.
- Authentication is constant-time: the presented key's SHA-256 is compared
  with `crypto.timingSafeEqual` against the stored hash. When the prefix is
  unknown, the comparison runs against a dummy hash so unknown-prefix and
  wrong-secret requests take comparable time.

## Key kinds and scopes

| kind | may call |
|---|---|
| `read` | read-risk tools only (`search_docs`, `get_account_status`, `list_tickets`, `get_policy`, `read_audit_log` if allow-listed) |
| `write` | read tools plus `propose_action` |
| `approver` | everything `write` can, plus `approve_action` |

- `allowed_tools` is validated against the live tool registry at creation:
  unknown names are rejected, read keys cannot hold write tools, write keys
  cannot hold `approve_action`, and approver keys must include it.
- The same rules are enforced again on every call (defence in depth): the
  API returns 403 `forbidden_tool` and MCP simply does not register the tool.
- Non-tool scopes (currently only `customers.write`) gate
  `POST /v1/customers:upsert`.
- An approver key can only be created by a human: the dashboard flow or the
  CLI with `--i-am-a-human` (which prints a warning). There is no API path
  to create keys at all in the MVP.

## Database controls (migration 012)

- `app.api_keys` has forced row-level security; `app_user` can SELECT,
  INSERT and UPDATE but has no DELETE grant — revocation sets `revoked_at`.
- `app.resolve_api_key(prefix)` is a `SECURITY DEFINER` function that
  returns only the columns authentication needs for an exact prefix match.
  `EXECUTE` is granted to `app_user` only and revoked from `PUBLIC`; it
  cannot be used to enumerate keys (tested).
- `last_used_at` is updated at most once per minute per key.

## HTTP tool API (`/v1`)

- Auth: `Authorization: Bearer sa_live_...`. The tenant comes **only** from
  the key — never from the URL, body or headers.
- Every tool call runs through the same registry the agent uses, so audit
  rows, input/output validation, savepoints and tenant transactions are
  identical. The audit record stores the key **prefix** (never the key).
- `actor` is `mcp` for all key calls, including approvals — the audit log
  shows who approved without pretending a human was present.
- Rate limits (in-memory, per process, reset on restart): 60 requests/minute
  and 10 write-tool calls/minute per key; `429` + `Retry-After` on excess.
- Body limits: 256 KB for tool calls, 1 MB for `customers:upsert` (max 500
  rows per call). JSON only.
- Errors use stable codes (`unauthorized`, `forbidden_tool`,
  `invalid_input`, `not_found`, `rate_limited`, `internal`) and never include
  stack traces, SQL or internal ids.
- No CORS headers on key-authenticated endpoints — they are
  server-to-server.
- `GET /v1/health` requires a valid key; `GET /health` stays unauthenticated
  and returns no tenant data.
- Authentication failures are logged with the key prefix and reason only.

## MCP server (`/mcp`)

- Same bearer key opens a Streamable HTTP session. The tenant and scopes are
  fixed at session start; the key is re-authenticated on **every** tool
  call, so revocation or expiry takes effect immediately mid-session.
- Sessions are in-memory with a 30-minute idle TTL, a per-key cap (5) and a
  global cap; they do not survive a restart (clients simply reconnect).
- Only tools the key may call are registered, with names, descriptions and
  JSON schemas derived from the registry. `approve_action` appears only for
  approver keys.

## Prompt-injection note

Ticket text is untrusted input to the model, and an external MCP/HTTP client
could be manipulated into calling tools. `approve_action` therefore requires
an **approver** key (human-issued) in addition to the existing action state
machine — a read or write key cannot approve even if tricked, and the agent
actor is always refused by the tool itself.

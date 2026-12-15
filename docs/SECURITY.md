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

## Channels (migration 013): widget and inbound email

### Widget

- The public key (`wk_…`) is not a secret; it only resolves which tenant a
  request belongs to via `app.resolve_widget_key` (SECURITY DEFINER,
  `EXECUTE` to `app_user` only, returns only what session setup needs).
- Every widget request must come from an `Origin` listed in the tenant's
  `allowed_origins` (exact origin match). Preflight `OPTIONS` carries the
  key as `?key=` because preflights have no body or auth headers.
- Sessions are short-lived (2 h) HMAC-signed tokens
  (`WIDGET_SESSION_SECRET`) carrying tenant, session id, verified flag and —
  only after a successful identity check — the customer ref and email.
- Verified identity is a host-backend-signed HS256 JWT (`sub` = customer
  ref, `aud` = widget public key, 60 s clock tolerance) verified against
  the per-tenant widget secret stored AES-256-GCM encrypted
  (`APP_ENCRYPTION_KEY`, `widget_secret_enc`). An invalid or absent token
  silently yields an anonymous session.
- Rate limits (in-memory, per process): 5 sessions/minute per IP;
  20 messages/hour per session and 60/hour per IP per tenant. Message text
  is stripped of control characters and capped at 4 000 chars.
- Tickets created from the widget store `identity_verified` only when the
  identity JWT verified; anonymous sessions get `anon:<session>` refs.

### Inbound email

- Postmark posts to `/v1/inbound/email/<token>`; the path token resolves
  the tenant via `app.resolve_inbound_token` and a shared secret (Basic
  auth password or `X-Inbound-Secret`, SHA-256 compared with
  `timingSafeEqual`) must also match.
- Dedupe is on the RFC `Message-ID` header (what mail clients reference),
  falling back to Postmark's `MessageID`; a unique index plus a
  conflict-tolerant insert covers concurrent duplicates.
- Loop guards: `Auto-Submitted`, bulk/junk precedence, `X-Autoreply`,
  `List-Id`, `no-reply`/`mailer-daemon`/`postmaster` senders, and mail
  from the tenant's own `from_address` are acknowledged but ignored.
- Sender→customer matching sets `email_matched` (never
  `identity_verified`). The tool layer treats email-matched customers as
  weaker than verified widget/api identities: `get_account_status` is
  refused for anonymous tickets, and `propose_action` returns
  `suggested` instead of `proposed` unless the tenant opts in with
  `settings.email_identity_allows_actions`.

### Worker and outbound

- `app.jobs` is claimed only through `app.claim_next_job` (SECURITY
  DEFINER, `EXECUTE` to `app_user` only): SKIP LOCKED, one active
  `run_ticket` per ticket (partial unique index), max 3 running jobs per
  tenant (fairness), 5-minute stale-lock reclaim, `run_after` honoured.
- `app.outbound_messages` stores customer-facing replies. Agent answers and
  clarifying questions auto-send when the tenant's `auto_send_answers`
  switch is on (default true for new tenants); otherwise they wait in
  `pending_approval`. The fixed holding reply and handoff acknowledgement
  always send — they are fixed templates that never claim an action
  happened. Only account ACTIONS wait for approval per the per-action
  autonomy setting. A pending account action plus completion-claim wording
  forces the fixed holding reply instead (defence in depth).
- Email sends go through Postmark with a custom RFC `Message-ID`
  (`<ticket-<id>-<outbound-id>@<reply_to_domain>>`) plus `In-Reply-To` /
  `References` so customer replies thread back onto the same ticket.
  Minimum 2 minutes between outbound emails per ticket.
- The daily model-spend cap (`settings.daily_cost_cap_micro_dollars`,
  default $5) skips the run, leaves an internal note and hands the ticket
  off when reached.

## Dashboard (`apps/dashboard`, Step 12)

- Authentication is Supabase Auth (email/password). Sessions are cookies via
  `@supabase/ssr`; middleware refreshes them on every request. All data access
  goes through server components/actions using the service `DATABASE_URL` under
  `app_user`, so forced RLS still applies — the dashboard never bypasses RLS.
- Authorization is a second, explicit layer on top of RLS: `authorize(role,
  permission)` in `packages/core/src/authz.ts` maps `viewer`/`admin`/`owner`
  roles (migration 014 `app.tenant_members`) to permissions. Every server action
  calls `requirePermissionOrThrow` before touching data; viewers can read,
  admins write, owners additionally manage policy activation, autonomy,
  channels, approver keys and members.
- CSRF: server actions verify the request `Origin` against
  `DASHBOARD_ORIGIN`/request host and same-origin cookies; Next.js server
  actions also require the action id, so cross-site posts are rejected twice.
- CSP is set per-request in middleware (`src/lib/csp.ts`):
  `script-src 'self' 'unsafe-inline'`, `object-src 'none'`,
  `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`,
  `connect-src` limited to self + Supabase. A nonce + `strict-dynamic`
  policy was tried first, but Next.js only emits nonces on dynamically
  rendered routes — static routes like `/login` can never carry one, and
  `strict-dynamic` disables the `'self'` allowlist, which left every page
  without working JavaScript. Revisit nonce coverage before any public
  deploy; `unsafe-inline` is the documented trade-off for now.
- Secrets stay server-side: `SUPABASE_ANON_KEY` is public-safe, but the
  dashboard's DB access uses `DATABASE_URL` (app_user) in server code only.
  A build-time scan (`scripts/check-client-secrets.mjs`, run in tests)
  asserts no `GEMINI`, `DATABASE_URL`, `service_role`, or live key material
  reaches client chunks. `@support-agent/core` has a narrow `./policy`
  subpath export so client components never import the env loader.
- XSS: all user/customer content renders as text (`MessageBody`, ticket
  table); no `dangerouslySetInnerHTML`. Approvals show customer facts so a
  human sees the same context the policy engine used.

## Invite-only onboarding (migration 015/016)

- **Public landing + access requests** (`/` and `submit_access_request`):
  writes go through a SECURITY DEFINER function that can only INSERT into
  `app.access_requests` — it cannot read or modify anything else (tested).
  Server-side Zod validation, length caps, a honeypot field, per-IP and
  per-email rate limits, and identical success responses for duplicates,
  honeypot hits and rate-limit hits (no email enumeration). All request
  fields are stored and rendered as plain text.
- **Platform admins** are a separate flag in `app.platform_admins` (forced
  RLS, no policies — only the SECURITY DEFINER review functions and the
  `platform-admins:*` CLIs touch it). A tenant owner is NOT a platform
  admin; `/access-requests` calls `requirePlatformAdmin()` which checks the
  flag, not the membership role. Approve/reject are written to
  `app.platform_audit_log`.
- **Invites**: only the SHA-256 hash of the token is stored
  (`generateInviteToken`, 32-byte base64url, 7-day TTL, single use). The
  plaintext token exists only in the admin's one-time display and the
  invitee's URL. `accept_invite` is SECURITY DEFINER with pinned
  `search_path`; it creates the tenant, owner membership, default policy and
  channels row only for a valid unused invite and only for the invited
  `auth.users` id — it cannot create memberships for another user or join an
  existing tenant (tested).
- **Sign-up is invite-only**: `SIGNUP_MODE` defaults to `invite_only`; the
  open sign-up path is removed and `SIGNUP_MODE=open` throws unless `SMTP_*`
  vars are configured. Accounts are created by `users:create` (CLI, human)
  or invite acceptance via Supabase Auth `signUp` — the dashboard never
  writes `auth.users` directly and holds no privileged DB credentials
  (`DATABASE_URL` is `app_user`; forced RLS applies everywhere).
- **Launch gating**: `tenants.launch_status` (`draft`/`live`) can only be
  changed through `set_tenant_launch_status` — migration 016 revoked the
  broad column UPDATE on `app.tenants` so members cannot flip it directly.
  Launch requires ≥1 ingested document and an active policy, is owner-only,
  and is audited. In `draft`, the widget and inbound-email endpoints do not
  run the agent (a ticket is created for a human plus a "not available yet"
  notice), the worker skips queued `run_ticket` jobs, and only the
  onboarding test chat (which cannot create actions) works.
- **Customer-facing replies auto-send; actions do not**: answers, holding
  replies and handoff acknowledgements are queued as `approved` and sent
  without approval; account ACTIONS still go through the per-action
  autonomy/approval path. A defence-in-depth check downgrades any reply
  that claims an action already happened while one is pending.
- **Document `kind`**: uploads/URLs are tagged `primary` or `extra`
  (migration 016); extra docs are labelled on the Docs page so customers'
  internal FAQs are distinguishable from official docs.
- **Known limitation**: invite acceptance depends on Supabase Auth
  `signUp`; with "Confirm email" ON, Supabase's built-in mailer is
  rate-limited (~a few/hour) and invites fail. The dashboard therefore
  requires "Confirm email" OFF (documented in `docs/MANUAL_STEPS.md`) — no
  email is sent at any point in the flow.

## Secret and credential rotation

- `APP_USER_PASSWORD` (Supabase `app_user` role): rotate by changing the
  role password in Supabase, updating `DATABASE_URL`/`APP_DATABASE_URL`
  connection strings everywhere they are used (API, worker, dashboard,
  CLIs, `.env`), then re-running `pnpm db:migrate --apply` is NOT required —
  the runner only sets the password when it changes; verify app_user can
  still log in with the new password.
- Widget secrets: `pnpm channels:init --tenant <uuid> ...` re-run rotates
  `widget_secret_enc`/hash, the inbound token and inbound secret. Old widget
  identity JWTs stop verifying immediately; update the host backend's
  signing secret and re-embed if the public key changed (it does not —
  `widget_public_key` is stable per tenant).
- Inbound email credentials: rotation via `channels:init` issues a new
  inbound token (new webhook URL path) and secret; update the Postmark
  inbound webhook URL/password at the same time or mail will 401.
- API keys: revoke in the dashboard (API keys screen) or
  `pnpm keys:revoke --tenant <uuid> --key-id <id>`; create a replacement
  with `pnpm keys:create`. Revocation is checked on every API/MCP call
  (per-call re-auth), so a stolen key dies immediately. Keys are stored
  as SHA-256 hashes only and shown once at creation.
- `WIDGET_SESSION_SECRET`: rotating invalidates all live widget sessions
  (customers re-open the widget; tickets are unaffected).
- `APP_ENCRYPTION_KEY`: rotating requires re-encrypting every
  `widget_secret_enc`; there is no automatic re-encryption — rotate
  channel secrets via `channels:init` after changing the key, or plan a
  migration. Treat this key as the most sensitive env secret.
- `POSTMARK_SERVER_TOKEN`: rotate in the Postmark dashboard and update
  `.env`; queued email jobs retry automatically.
- `SUPABASE_ANON_KEY` / `SUPABASE_URL`: managed by Supabase project
  settings; the anon key is public-safe by design (RLS does the work).

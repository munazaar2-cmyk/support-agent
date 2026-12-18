# Real-browser end-to-end test.
#
# Covers the invite-only onboarding flow against the real stack:
# landing page -> request access -> platform admin approves -> invite link ->
# set password -> onboarding wizard -> launch -> widget answers a question.
#
# Requires the Supabase project env in the repo-root .env (the e2e helpers use
# the privileged DATABASE_URL only to confirm the invited email the way
# Supabase Auth would once SMTP is configured — this mirrors the documented
# manual step in docs/MANUAL_STEPS.md). Never commit real secrets.

Env vars: `E2E_ADMIN_EMAIL` (default devin-mvp-test@mailinator.com) and `E2E_ADMIN_PASSWORD` (required — the platform-admin password; set it in your shell or .env, never commit it).

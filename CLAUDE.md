# SaaS Support Agent

SaaS Support Agent is a multi-tenant AI support agent for small SaaS companies. It works a ticket end to end: reads the question, searches the company's docs, reads the customer's real account, decides under the company's written policy, proposes an account action (password reset, plan change, refund, cancellation) and drafts the reply. A person approves actions at first, and autonomy is configurable per action type (suggest, approve, automatic).

## Non-negotiable rules

- Before doing any work, read docs/PROJECT.md and docs/PROGRESS.md.
- After finishing any step, update docs/PROGRESS.md.
- Work in small steps; run typecheck and tests after each change.
- Never use `any` or `@ts-ignore`.
- Never invent library APIs; read the installed package types instead.
- Never call the real Gemini API from tests.
- Never commit secrets.

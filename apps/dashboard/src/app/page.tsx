import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '../lib/supabase/server.ts';
import { PRODUCT_NAME } from '../lib/product.ts';
import { RequestAccessForm } from '../components/landing/request-access-form.tsx';

export const dynamic = 'force-dynamic';

const STEPS = [
  {
    title: 'Connect your docs',
    body: 'Upload help articles, docs, and your help center. The agent searches them before every answer and cites its sources.',
  },
  {
    title: 'Write your policy',
    body: 'Your support rules in plain English — refund windows, retention offers, what needs a human. The agent can only act inside it.',
  },
  {
    title: 'Launch',
    body: 'Embed the chat widget or connect your support inbox. Every account action waits for your approval until you say otherwise.',
  },
];

const SAFETY = [
  {
    title: 'Approval-first account actions',
    body: 'Refunds, plan changes, cancellations and password resets are proposed, never executed silently. You approve each one — or tune autonomy per action type.',
  },
  {
    title: 'Your written policy, enforced',
    body: 'The agent evaluates every proposed action against your policy rules. Hard limits like refund windows and usage caps cannot be talked around — by customers or by the model.',
  },
  {
    title: 'Full audit log',
    body: 'Every ticket, tool call, decision and approval is recorded. You can export the audit trail at any time.',
  },
];

const FAQ = [
  {
    q: 'Does the agent talk to customers directly?',
    a: 'Yes — it answers questions from your docs and asks clarifying questions on its own. Anything that changes a customer account always goes through your approval queue first.',
  },
  {
    q: 'Can customers trick the agent into approving refunds?',
    a: 'The agent never approves anything — approval is a human action in the dashboard. On top of that, policy hard limits (refund window, amount caps, retention requirements) are enforced deterministically, and prompt-injection attempts are treated as data, not instructions.',
  },
  {
    q: 'What does it integrate with?',
    a: 'A chat widget you embed on your site, and inbound email via your support address. Account actions are proposed for your team to execute until live integrations are connected.',
  },
  {
    q: 'How do you handle my customers\u2019 data?',
    a: 'Customer records you import are isolated per workspace at the database level. The agent sees only the ticket it is working and the account facts you provide.',
  },
  {
    q: 'Is there a free trial?',
    a: 'Access is invite-only while we onboard a small group of teams. Request access above and we\u2019ll be in touch.',
  },
];

export default async function LandingPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) {
    redirect('/approvals');
  }

  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-6 py-5">
        <span className="text-lg font-bold tracking-tight">{PRODUCT_NAME}</span>
        <Link
          href="/login"
          className="rounded-lg border border-line px-4 py-2 text-sm font-medium hover:bg-card"
        >
          Sign in
        </Link>
      </header>

      <main>
        <section className="mx-auto max-w-3xl px-6 pb-16 pt-14 text-center sm:pt-20">
          <h1 className="text-4xl font-bold leading-tight tracking-tight sm:text-5xl">
            AI support that knows your product — and follows your rules.
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg text-muted">
            {PRODUCT_NAME} reads your docs, checks the customer&apos;s real account,
            applies your written policy, and drafts the reply. Account actions wait
            for your approval. You stay in control.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <a
              href="#request-access"
              className="rounded-lg bg-accent px-6 py-3 text-sm font-semibold text-accent-fg transition hover:opacity-90"
            >
              Request access
            </a>
            <Link
              href="/login"
              className="rounded-lg border border-line px-6 py-3 text-sm font-medium hover:bg-card"
            >
              Sign in
            </Link>
          </div>
        </section>

        <section className="border-t border-line bg-card/50">
          <div className="mx-auto max-w-5xl px-6 py-16">
            <h2 className="text-center text-2xl font-semibold">How it works</h2>
            <ol className="mt-10 grid gap-8 sm:grid-cols-3">
              {STEPS.map((step, index) => (
                <li key={step.title} className="text-center sm:text-left">
                  <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-accent/15 text-sm font-bold text-accent sm:mx-0">
                    {index + 1}
                  </div>
                  <h3 className="mt-4 text-lg font-semibold">{step.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="mx-auto max-w-5xl px-6 py-16">
          <h2 className="text-center text-2xl font-semibold">Built for safety</h2>
          <div className="mt-10 grid gap-6 sm:grid-cols-3">
            {SAFETY.map(item => (
              <div key={item.title} className="rounded-xl border border-line p-6">
                <h3 className="font-semibold">{item.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{item.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="border-t border-line bg-card/50">
          <div className="mx-auto max-w-3xl px-6 py-16">
            <h2 className="text-center text-2xl font-semibold">Frequently asked questions</h2>
            <div className="mt-8 space-y-3">
              {FAQ.map(item => (
                <details
                  key={item.q}
                  className="group rounded-xl border border-line bg-card p-5 open:pb-5"
                >
                  <summary className="cursor-pointer list-none font-medium marker:hidden">
                    {item.q}
                    <span className="float-right text-muted transition group-open:rotate-45">+</span>
                  </summary>
                  <p className="mt-3 text-sm leading-relaxed text-muted">{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section id="request-access" className="mx-auto max-w-2xl scroll-mt-8 px-6 py-16">
          <h2 className="text-center text-2xl font-semibold">Request access</h2>
          <p className="mt-2 text-center text-sm text-muted">
            Access is invite-only while we onboard a small group of teams.
          </p>
          <div className="mt-8 rounded-2xl border border-line bg-card p-6 sm:p-8">
            <RequestAccessForm />
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-5xl flex-col items-center justify-between gap-2 px-6 py-6 text-xs text-muted sm:flex-row">
          <span>{PRODUCT_NAME}</span>
          <span>AI support, under your policy.</span>
        </div>
      </footer>
    </div>
  );
}

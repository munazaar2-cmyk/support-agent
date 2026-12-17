import Link from 'next/link';
import {
  countDocuments,
  countTicketsByStatus,
  getChannelDashboard,
  getTenantProfile,
  getTodayOverview,
  listPendingApprovals,
  listPolicies,
  listTickets,
} from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { PRODUCT_NAME } from '../../../lib/product.ts';
import { Badge, Card, EmptyState, PageHeader, statusTone } from '../../../components/ui.tsx';
import { TicketTable } from '../../../components/ticket-table.tsx';

function StatCard({
  label,
  value,
  href,
  tone = 'default',
}: {
  label: string;
  value: number | string;
  href?: string;
  tone?: 'default' | 'warn' | 'danger';
}) {
  const ring =
    tone === 'danger'
      ? 'border-danger/40'
      : tone === 'warn'
        ? 'border-warn/40'
        : 'border-line';
  const inner = (
    <Card className={`border ${ring} ${href ? 'transition hover:shadow-md' : ''}`}>
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      <div className="mt-1 text-xs text-muted">{label}</div>
    </Card>
  );
  return href ? <Link href={href}>{inner}</Link> : inner;
}

function HealthCheck({
  ok,
  label,
  detail,
  href,
}: {
  ok: boolean;
  label: string;
  detail?: string;
  href?: string;
}) {
  const inner = (
    <li className="flex items-start gap-2.5 py-2">
      <span
        aria-hidden
        className={`mt-0.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full ${
          ok ? 'bg-emerald-500' : 'bg-red-500'
        }`}
      />
      <div className="min-w-0">
        <div className="text-sm font-medium">{label}</div>
        {detail ? <div className="text-xs text-muted">{detail}</div> : null}
      </div>
    </li>
  );
  return href && !ok ? <Link href={href} className="block rounded hover:bg-bg">{inner}</Link> : inner;
}

export default async function OverviewPage() {
  const ctx = await requireSession();
  const [profile, counts, approvals, docs, recent, today, channel, policies] = await Promise.all([
    getTenantProfile(ctx.tenantId),
    countTicketsByStatus(ctx.tenantId),
    listPendingApprovals(ctx.tenantId),
    countDocuments(ctx.tenantId),
    listTickets(ctx.tenantId, {}, 6),
    getTodayOverview(ctx.tenantId),
    getChannelDashboard(ctx.tenantId),
    listPolicies(ctx.tenantId),
  ]);

  const waitingOnYou = approvals.length + counts.waiting_approval;
  const policyActive = policies.some(p => p.status === 'active');
  const modelKeySet = Boolean(process.env.GEMINI_API_KEY);
  const spendUsd = today.spendMicroToday / 1_000_000;
  const capUsd = channel.dailyCostCapMicro === null ? null : channel.dailyCostCapMicro / 1_000_000;
  const workerSeen = today.workerLastSeenAt !== null;
  const avgSec =
    today.avgResponseMs === null ? '—' : `${(today.avgResponseMs / 1000).toFixed(1)}s`;

  const healthChecks = [
    {
      ok: docs > 0,
      label: 'Knowledge base has documents',
      detail: docs > 0 ? `${docs} document${docs === 1 ? '' : 's'} ready` : 'Upload docs so the agent can answer questions',
      href: '/docs',
    },
    {
      ok: policyActive,
      label: 'Support policy is active',
      detail: policyActive ? 'The agent follows your written rules' : 'Write and activate a policy',
      href: '/policy',
    },
    {
      ok: workerSeen,
      label: 'Background worker is running',
      detail: workerSeen
        ? `Last activity ${new Date(today.workerLastSeenAt!).toLocaleString()}`
        : 'No jobs have run yet — start the worker process',
      href: '/actions',
    },
    {
      ok: modelKeySet,
      label: 'AI model key is configured',
      detail: modelKeySet ? 'Gemini key found' : 'Set GEMINI_API_KEY for the worker',
      href: '/settings',
    },
    {
      ok: channel.configured,
      label: 'A channel is configured',
      detail: channel.configured ? 'Widget and email credentials exist' : 'Initialize channels',
      href: '/channels',
    },
    {
      ok: today.widgetSeen || channel.allowedOrigins.length > 0,
      label: 'Widget has been seen',
      detail:
        today.widgetSeen || channel.allowedOrigins.length > 0
          ? 'Customers can reach the agent'
          : 'Embed the widget snippet on your site',
      href: '/channels',
    },
  ];
  const healthOk = healthChecks.every(c => c.ok);

  const needsAttention: { label: string; count: number; href: string }[] = [];
  if (approvals.length > 0) {
    needsAttention.push({ label: 'Actions waiting for your approval', count: approvals.length, href: '/approvals' });
  }
  if (counts.waiting_approval > 0) {
    needsAttention.push({ label: 'Tickets waiting on approval', count: counts.waiting_approval, href: '/tickets?status=waiting_approval' });
  }
  if (today.failedJobsToday > 0) {
    needsAttention.push({ label: 'Failed background jobs today', count: today.failedJobsToday, href: '/actions' });
  }
  if (counts.handed_off > 0) {
    needsAttention.push({ label: 'Tickets handed to a human', count: counts.handed_off, href: '/tickets?status=handed_off' });
  }

  return (
    <>
      <PageHeader
        title={`Welcome back${profile.name ? `, ${profile.name}` : ''}`}
        subtitle={
          profile.launchStatus === 'live'
            ? `${PRODUCT_NAME} is live and answering customers.`
            : `${PRODUCT_NAME} is in draft — finish setup to start answering customers.`
        }
      />

      {profile.launchStatus === 'draft' ? (
        <Card className="mb-6 border-warn/40 bg-warn/5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium">Your workspace is not live yet</div>
              <p className="mt-0.5 text-xs text-muted">
                The widget and email stay quiet until you launch. The test chat works now.
              </p>
            </div>
            <Link
              href="/onboarding"
              className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg"
            >
              Finish setup
            </Link>
          </div>
        </Card>
      ) : null}

      <h2 className="mb-2 text-sm font-semibold">Today</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Tickets handled" value={today.ticketsHandled} href="/tickets" />
        <StatCard label="Answered automatically" value={today.answeredAutomatically} href="/tickets?status=answered" />
        <StatCard
          label="Waiting on you"
          value={waitingOnYou}
          href="/approvals"
          tone={waitingOnYou > 0 ? 'warn' : 'default'}
        />
        <StatCard
          label="Handed to a human"
          value={today.handedToHuman}
          href="/tickets?status=handed_off"
          tone={today.handedToHuman > 0 ? 'danger' : 'default'}
        />
        <StatCard label="Avg response time" value={avgSec} />
        <StatCard
          label="Model spend today"
          value={capUsd === null ? `$${spendUsd.toFixed(2)}` : `$${spendUsd.toFixed(2)} / $${capUsd.toFixed(2)}`}
          href="/settings"
          tone={capUsd !== null && spendUsd >= capUsd ? 'danger' : 'default'}
        />
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <h2 className="mb-2 text-sm font-semibold">Needs attention</h2>
          {needsAttention.length === 0 ? (
            <Card>
              <p className="text-sm text-muted">Nothing needs your attention right now.</p>
            </Card>
          ) : (
            <Card className="divide-y divide-line p-0">
              {needsAttention.map(item => (
                <Link
                  key={item.label}
                  href={item.href}
                  className="flex items-center justify-between px-4 py-3 text-sm hover:bg-bg"
                >
                  <span>{item.label}</span>
                  <span className="font-semibold tabular-nums">{item.count}</span>
                </Link>
              ))}
            </Card>
          )}

          <div className="mt-8">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Recent tickets</h2>
              <div className="flex items-center gap-3 text-sm">
                <Badge tone={statusTone(profile.launchStatus === 'live' ? 'active' : 'draft')}>
                  {profile.launchStatus === 'live' ? 'Live' : 'Draft'}
                </Badge>
                <Link href="/tickets" className="text-accent hover:underline">
                  View all →
                </Link>
              </div>
            </div>
            {recent.items.length === 0 ? (
              <EmptyState>
                No tickets yet. Embed the widget or connect email to start receiving them.
              </EmptyState>
            ) : (
              <TicketTable items={recent.items} />
            )}
          </div>
        </div>

        <div className="min-w-0 space-y-6">
          <Card>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Setup health</h2>
              <Badge tone={healthOk ? 'green' : 'amber'}>{healthOk ? 'All good' : 'Needs work'}</Badge>
            </div>
            <ul className="divide-y divide-line">
              {healthChecks.map(c => (
                <HealthCheck key={c.label} {...c} />
              ))}
            </ul>
            {!healthOk ? (
              <Link href="/onboarding" className="mt-3 inline-block text-sm text-accent hover:underline">
                Reopen setup wizard →
              </Link>
            ) : null}
          </Card>

          <Card>
            <h2 className="mb-1 text-sm font-semibold">Test the agent</h2>
            <p className="mb-3 text-sm text-muted">
              Try a question against your docs and policy before customers do. Test chats never create real actions.
            </p>
            <Link
              href="/onboarding"
              className="inline-block rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-fg"
            >
              Open test chat
            </Link>
          </Card>
        </div>
      </div>
    </>
  );
}

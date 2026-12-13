import Link from 'next/link';
import {
  countDocuments,
  countTicketsByStatus,
  getTenantProfile,
  listPendingApprovals,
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

export default async function OverviewPage() {
  const ctx = await requireSession();
  const [profile, counts, approvals, docs, recent] = await Promise.all([
    getTenantProfile(ctx.tenantId),
    countTicketsByStatus(ctx.tenantId),
    listPendingApprovals(ctx.tenantId),
    countDocuments(ctx.tenantId),
    listTickets(ctx.tenantId, {}, 6),
  ]);
  const attention = approvals.length + counts.waiting_approval;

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

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard
          label="Needs attention"
          value={attention}
          href="/approvals"
          tone={attention > 0 ? 'warn' : 'default'}
        />
        <StatCard label="Open tickets" value={counts.open} href="/tickets?status=open" />
        <StatCard
          label="Handed off"
          value={counts.handed_off}
          href="/tickets?status=handed_off"
          tone={counts.handed_off > 0 ? 'danger' : 'default'}
        />
        <StatCard label="Answered" value={counts.answered} href="/tickets?status=answered" />
        <StatCard label="Resolved" value={counts.resolved} href="/tickets?status=resolved" />
        <StatCard label="Docs ingested" value={docs} href="/docs" />
      </div>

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
    </>
  );
}

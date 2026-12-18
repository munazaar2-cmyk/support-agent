import Link from 'next/link';
import { listActions, listPendingApprovals } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { Badge, Card, EmptyState, PageHeader, statusTone } from '../../../components/ui.tsx';
import { ApprovalList } from './approval-list.tsx';
import { formatMoney } from '../../../lib/format.ts';

const VIEWS = [
  { key: 'pending', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'executed', label: 'Executed' },
] as const;
type View = (typeof VIEWS)[number]['key'];

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  const ctx = await requireSession();
  const { view: raw } = await searchParams;
  const view: View = VIEWS.some(v => v.key === raw) ? (raw as View) : 'pending';
  const canDecide = ctx.role === 'admin' || ctx.role === 'owner';
  const content =
    view === 'pending'
      ? await renderPending(ctx.tenantId, canDecide)
      : await DecidedHistory({ tenantId: ctx.tenantId, status: view });

  return (
    <>
      <PageHeader
        title="Approvals"
        subtitle="Account actions and held replies that need a human decision."
      />
      <nav className="mb-4 flex flex-wrap gap-2" aria-label="Approval filters">
        {VIEWS.map(v => (
          <Link
            key={v.key}
            href={`/approvals?view=${v.key}`}
            aria-current={view === v.key ? 'page' : undefined}
            className={`rounded px-3 py-1.5 text-sm ${
              view === v.key ? 'bg-accent font-medium text-accent-fg' : 'border border-line hover:bg-bg'
            }`}
          >
            {v.label}
          </Link>
        ))}
      </nav>
      {content}
    </>
  );
}

async function renderPending(tenantId: string, canDecide: boolean) {
  const items = await listPendingApprovals(tenantId);
  if (items.length === 0) {
    return <EmptyState>Nothing waiting. The agent will show up here when it needs you.</EmptyState>;
  }
  return <ApprovalList items={items} canDecide={canDecide} />;
}

async function DecidedHistory({ tenantId, status }: { tenantId: string; status: string }) {
  const { items } = await listActions(tenantId, { status, limit: 100 });
  if (items.length === 0) {
    return <EmptyState>No {status} actions yet.</EmptyState>;
  }
  return (
    <Card className="overflow-x-auto p-0">
      <table className="w-full min-w-[640px] text-sm">
        <thead>
          <tr className="border-b border-line text-left text-xs text-muted">
            <th className="px-4 py-2 font-medium">Ticket</th>
            <th className="px-4 py-2 font-medium">Action</th>
            <th className="px-4 py-2 font-medium">Amount</th>
            <th className="px-4 py-2 font-medium">Status</th>
            <th className="px-4 py-2 font-medium">Decided by</th>
            <th className="px-4 py-2 font-medium">When</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {items.map(item => (
            <tr key={item.id}>
              <td className="px-4 py-2">
                <Link href={`/tickets/${item.ticketId}`} className="text-accent hover:underline">
                  {item.ticketSubject}
                </Link>
              </td>
              <td className="px-4 py-2">{item.type.replace(/_/g, ' ')}</td>
              <td className="px-4 py-2 tabular-nums">
                {item.amountCents === null ? '—' : formatMoney(item.amountCents)}
              </td>
              <td className="px-4 py-2">
                <Badge tone={statusTone(item.status)}>{item.status}</Badge>
              </td>
              <td className="px-4 py-2 text-muted">{item.approver ?? '—'}</td>
              <td className="px-4 py-2 text-muted">{new Date(item.updatedAt).toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

import Link from 'next/link';
import { listTickets, type TicketListFilter } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { EmptyState, PageHeader } from '../../../components/ui.tsx';
import { TicketTable } from '../../../components/ticket-table.tsx';
import { TicketFilters } from './filters.tsx';

export default async function TicketsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireSession();
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const filter: TicketListFilter = {
    status: one(params.status),
    tag: one(params.tag),
    channel: one(params.channel),
    q: one(params.q),
    cursor: one(params.cursor),
  };
  const { items, nextCursor } = await listTickets(ctx.tenantId, filter);

  const qs = (cursor?: string | null) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries({
      status: filter.status,
      tag: filter.tag,
      channel: filter.channel,
      q: filter.q,
    })) {
      if (v) sp.set(k, v);
    }
    if (cursor) sp.set('cursor', cursor);
    const s = sp.toString();
    return `/tickets${s ? `?${s}` : ''}`;
  };

  return (
    <>
      <PageHeader title="Tickets" subtitle="Every conversation the agent is working." />
      <TicketFilters current={filter} />
      {items.length === 0 ? (
        <EmptyState>No tickets match.</EmptyState>
      ) : (
        <TicketTable items={items} />
      )}
      <div className="mt-4 flex gap-3 text-sm">
        {nextCursor ? (
          <Link href={qs(nextCursor)} className="text-accent hover:underline">
            Next page →
          </Link>
        ) : null}
        <Link href="/tickets" className="text-muted hover:underline">
          Reset filters
        </Link>
      </div>
    </>
  );
}

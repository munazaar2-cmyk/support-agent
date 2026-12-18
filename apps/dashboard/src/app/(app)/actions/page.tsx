import Link from 'next/link';
import { listActions, listActionEvents, listAuditLog } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { Badge, Card, EmptyState, PageHeader, statusTone } from '../../../components/ui.tsx';
import { formatDateTime, formatMoney } from '../../../lib/format.ts';
import { AuditFilters } from './audit-filters.tsx';
import { MarkDoneButton } from './mark-done-button.tsx';

export default async function ActionLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireSession();
  const params = await searchParams;
  const tab = params.tab === 'audit' ? 'audit' : 'actions';
  const status = typeof params.status === 'string' ? params.status : undefined;
  const cursor = typeof params.cursor === 'string' ? params.cursor : undefined;
  const actor = typeof params.actor === 'string' ? params.actor : undefined;
  const event = typeof params.event === 'string' ? params.event : undefined;

  return (
    <>
      <PageHeader
        title="Action log"
        subtitle="Every proposed and executed account action, plus the raw audit trail."
      />
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        <Link
          href="/actions"
          className={`rounded px-3 py-1.5 ${tab === 'actions' ? 'bg-accent text-accent-fg' : 'border border-line'}`}
        >
          Actions
        </Link>
        <Link
          href="/actions?tab=audit"
          className={`rounded px-3 py-1.5 ${tab === 'audit' ? 'bg-accent text-accent-fg' : 'border border-line'}`}
        >
          Audit log
        </Link>
      </div>

      {tab === 'actions' ? (
        <ActionsTab ctx={ctx} status={status} cursor={cursor} />
      ) : (
        <AuditTab ctx={ctx} actor={actor} event={event} />
      )}
    </>
  );
}

async function ActionsTab({
  ctx,
  status,
  cursor,
}: {
  ctx: Awaited<ReturnType<typeof requireSession>>;
  status?: string;
  cursor?: string;
}) {
  const { items, nextCursor } = await listActions(ctx.tenantId, {
    status,
    cursor,
    limit: 50,
  });
  const events = await Promise.all(
    items.slice(0, 20).map(async a => ({
      actionId: a.id,
      events: await listActionEvents(ctx.tenantId, a.id),
    })),
  );
  const eventMap = new Map(events.map(e => [e.actionId, e.events]));

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">Status:</span>
        {['', 'proposed', 'approved', 'executing', 'executed', 'rejected', 'failed'].map(s => (
          <Link
            key={s || 'all'}
            href={s ? `/actions?status=${s}` : '/actions'}
            className={`rounded px-2 py-0.5 text-xs ${status === s || (!status && !s) ? 'bg-accent text-accent-fg' : 'border border-line'}`}
          >
            {s || 'all'}
          </Link>
        ))}
      </div>
      {items.length === 0 ? (
        <EmptyState>No actions recorded yet.</EmptyState>
      ) : (
        <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th className="py-1">Action</th>
              <th>Ticket</th>
              <th>Status</th>
              <th>Approver</th>
              <th>Created</th>
              <th>History</th>
            </tr>
          </thead>
          <tbody>
            {items.map(a => (
              <tr key={a.id} className="border-t border-line align-top">
                <td className="py-2 pr-3">
                  <div>{a.type.replace(/_/g, ' ')}</div>
                  {a.amountCents !== null ? (
                    <div className="text-xs text-muted">{formatMoney(a.amountCents)}</div>
                  ) : null}
                  {a.policyLine ? (
                    <div className="mt-1 max-w-xs text-xs text-muted">“{a.policyLine}”</div>
                  ) : null}
                </td>
                <td className="py-2 pr-3">
                  <Link href={`/tickets/${a.ticketId}`} className="text-accent hover:underline">
                    {a.ticketSubject}
                  </Link>
                </td>
                <td className="py-2 pr-3">
                  <Badge tone={statusTone(a.status)}>{a.status}</Badge>
                  {a.status === 'approved' && (ctx.role === 'admin' || ctx.role === 'owner') ? (
                    <span className="ml-2">
                      <MarkDoneButton actionId={a.id} />
                    </span>
                  ) : null}
                </td>
                <td className="py-2 pr-3 text-xs text-muted">{a.approver ?? '—'}</td>
                <td className="py-2 pr-3 text-xs text-muted">{formatDateTime(a.createdAt)}</td>
                <td className="py-2 text-xs">
                  {(eventMap.get(a.id) ?? []).length === 0 ? (
                    '—'
                  ) : (
                    <ul className="space-y-0.5">
                      {(eventMap.get(a.id) ?? []).map((e, i) => (
                        <li key={i}>
                          {e.fromStatus} → {e.toStatus} · {e.actor}
                          {e.note ? ` · ${e.note}` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
      {nextCursor ? (
        <Link
          href={`/actions?cursor=${nextCursor}${status ? `&status=${status}` : ''}`}
          className="mt-3 inline-block text-sm text-accent hover:underline"
        >
          Older actions →
        </Link>
      ) : null}
    </Card>
  );
}

async function AuditTab({
  ctx,
  actor,
  event,
}: {
  ctx: Awaited<ReturnType<typeof requireSession>>;
  actor?: string;
  event?: string;
}) {
  const entries = await listAuditLog(ctx.tenantId, {
    actor,
    event,
    limit: 200,
  });
  const canExport = ctx.role === 'admin' || ctx.role === 'owner';
  const qs = new URLSearchParams();
  if (actor) qs.set('actor', actor);
  if (event) qs.set('event', event);

  return (
    <>
      <AuditFilters actor={actor} event={event} />
      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted">{entries.length} entries (max 200 shown)</p>
          {canExport ? (
            <a
              href={`/audit-export${qs.size ? `?${qs}` : ''}`}
              className="rounded border border-line px-3 py-1.5 text-sm hover:bg-bg"
            >
              Export CSV
            </a>
          ) : null}
        </div>
        {entries.length === 0 ? (
          <EmptyState>No audit entries match.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="py-1">Time</th>
                <th>Actor</th>
                <th>Event</th>
                <th>Ticket</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {entries.map(e => (
                <tr key={e.id} className="border-t border-line">
                  <td className="py-1.5 pr-3 text-xs text-muted">{formatDateTime(e.createdAt)}</td>
                  <td className="py-1.5 pr-3 font-mono text-xs">{e.actor}</td>
                  <td className="py-1.5 pr-3">{e.event}</td>
                  <td className="py-1.5 pr-3 text-xs">
                    {e.ticketId ? (
                      <Link href={`/tickets/${e.ticketId}`} className="text-accent hover:underline">
                        {e.ticketId.slice(0, 8)}…
                      </Link>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="max-w-xs truncate py-1.5 text-xs text-muted">{e.reason ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </Card>
    </>
  );
}

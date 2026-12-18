import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTicketDetail, listPendingRepliesForTicket, listRunToolCalls } from '@support-agent/db';
import { requireSession } from '../../../../lib/auth.ts';
import { Badge, Card, EmptyState, PageHeader, statusTone } from '../../../../components/ui.tsx';
import { formatDateTime, formatMoney } from '../../../../lib/format.ts';
import { MessageBody } from '../../../../components/message-body.tsx';
import { TicketActions } from './ticket-actions.tsx';
import { HeldReplies } from './held-replies.tsx';
import { RunTrace } from './run-trace.tsx';
import type { RunSummary } from '@support-agent/db';

const KIND_LABELS: Record<string, string> = {
  answer: 'Answered the question',
  propose_action: 'Proposed an account action',
  handoff: 'Handed off to a human',
  needs_clarification: 'Asked the customer to clarify',
};

interface ParsedDecision {
  kind?: string;
  reason?: string;
  confidence?: number;
  citations?: { title: string; url: string; heading?: string }[];
}

function latestDecision(runs: RunSummary[]): ParsedDecision | null {
  const run = runs.find(r => r.decision && typeof r.decision === 'object');
  if (!run) return null;
  const d = run.decision as Record<string, unknown>;
  return {
    kind: typeof d.kind === 'string' ? d.kind : undefined,
    reason: typeof d.reason === 'string' ? d.reason : undefined,
    confidence: typeof d.confidence === 'number' ? d.confidence : undefined,
    citations: Array.isArray(d.citations)
      ? (d.citations as ParsedDecision['citations'])?.filter(
          (c): c is { title: string; url: string; heading?: string } =>
            !!c && typeof c.title === 'string' && typeof c.url === 'string',
        )
      : undefined,
  };
}

export default async function TicketDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const ctx = await requireSession();
  const detail = await getTicketDetail(ctx.tenantId, id);
  if (!detail) notFound();

  const canWrite = ctx.role === 'admin' || ctx.role === 'owner';
  const decision = latestDecision(detail.runs);
  const traces = await Promise.all(
    detail.runs.map(async run => ({
      run,
      toolCalls: await listRunToolCalls(ctx.tenantId, run.id),
    })),
  );
  const heldReplies = canWrite ? await listPendingRepliesForTicket(ctx.tenantId, id) : [];

  return (
    <>
      <PageHeader
        title={detail.ticket.subject}
        subtitle={`${detail.ticket.customerDisplayName ?? detail.ticket.customerEmail} · ${detail.ticket.channel} · opened ${formatDateTime(detail.ticket.createdAt)}`}
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card>
            <h2 className="mb-3 text-sm font-semibold">Conversation</h2>
            {detail.messages.length === 0 ? (
              <EmptyState>No messages yet.</EmptyState>
            ) : (
              <ol className="space-y-3">
                {detail.messages.map(m => (
                  <li key={m.id} className="rounded border border-line bg-bg p-3">
                    <div className="mb-1 flex items-center gap-2 text-xs text-muted">
                      <Badge tone={m.direction === 'internal' ? 'gray' : 'blue'}>
                        {m.role}
                      </Badge>
                      <span>{formatDateTime(m.createdAt)}</span>
                    </div>
                    {/* Rendered as text only — message content is untrusted. */}
                    <MessageBody body={m.body} />
                  </li>
                ))}
              </ol>
            )}
          </Card>

          <Card>
            <h2 className="mb-3 text-sm font-semibold">Agent trace</h2>
            {traces.length === 0 ? (
              <EmptyState>No agent runs yet.</EmptyState>
            ) : (
              <div className="space-y-4">
                {traces.map(({ run, toolCalls }) => (
                  <RunTrace key={run.id} run={run} toolCalls={toolCalls} />
                ))}
              </div>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          {decision ? (
            <Card>
              <h2 className="mb-2 text-sm font-semibold">What the agent decided</h2>
              <p className="text-sm">
                {decision.kind ? KIND_LABELS[decision.kind] ?? decision.kind.replace(/_/g, ' ') : 'No decision recorded.'}
                {decision.confidence !== undefined ? (
                  <span className="text-muted"> · confidence {Math.round(decision.confidence * 100)}%</span>
                ) : null}
              </p>
              {decision.reason ? <p className="mt-1 text-sm text-muted">{decision.reason}</p> : null}
              {decision.citations && decision.citations.length > 0 ? (
                <div className="mt-2">
                  <div className="text-xs font-medium text-muted">Sources it used</div>
                  <ul className="mt-1 space-y-1">
                    {decision.citations.map((c, i) => (
                      <li key={i} className="text-sm">
                        <a href={c.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                          {c.title}
                        </a>
                        {c.heading ? <span className="text-xs text-muted"> — {c.heading}</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </Card>
          ) : null}

          {detail.customerFacts ? (
            <Card>
              <h2 className="mb-2 text-sm font-semibold">Customer</h2>
              <dl className="space-y-1 text-sm">
                {detail.customerFacts.planName ? (
                  <div className="flex justify-between"><dt className="text-muted">Plan</dt><dd>{detail.customerFacts.planName}</dd></div>
                ) : null}
                {detail.customerFacts.subscriptionStatus ? (
                  <div className="flex justify-between"><dt className="text-muted">Subscription</dt><dd>{detail.customerFacts.subscriptionStatus}</dd></div>
                ) : null}
                {detail.customerFacts.amountPaidCents !== null ? (
                  <div className="flex justify-between"><dt className="text-muted">Amount paid</dt><dd>{formatMoney(detail.customerFacts.amountPaidCents)}</dd></div>
                ) : null}
                {detail.customerFacts.priorRefundCount !== null ? (
                  <div className="flex justify-between"><dt className="text-muted">Prior refunds</dt><dd>{detail.customerFacts.priorRefundCount}</dd></div>
                ) : null}
                {detail.customerFacts.usageLevel ? (
                  <div className="flex justify-between"><dt className="text-muted">Usage</dt><dd>{detail.customerFacts.usageLevel}</dd></div>
                ) : null}
              </dl>
            </Card>
          ) : null}

          <Card>
            <h2 className="mb-2 text-sm font-semibold">Ticket</h2>
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between">
                <dt className="text-muted">Status</dt>
                <dd>
                  <Badge tone={statusTone(detail.ticket.status)}>
                    {detail.ticket.status.replace(/_/g, ' ')}
                  </Badge>
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted">Tag</dt>
                <dd>{detail.ticket.tag.replace(/_/g, ' ')}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted">Channel</dt>
                <dd>{detail.ticket.channel}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted">Customer ref</dt>
                <dd className="font-mono text-xs">{detail.ticket.customerRef}</dd>
              </div>
            </dl>
            <Link href="/tickets" className="mt-3 inline-block text-xs text-accent hover:underline">
              ← All tickets
            </Link>
          </Card>

          {heldReplies.length > 0 ? <HeldReplies replies={heldReplies} /> : null}

          {detail.actions.length > 0 ? (
            <Card>
              <h2 className="mb-2 text-sm font-semibold">Actions</h2>
              <ul className="space-y-2 text-sm">
                {detail.actions.map(a => (
                  <li key={a.id} className="rounded border border-line p-2">
                    <div className="flex items-center justify-between">
                      <span>{a.type.replace(/_/g, ' ')}</span>
                      <Badge tone={statusTone(a.status)}>{a.status}</Badge>
                    </div>
                    {a.amountCents !== null ? (
                      <div className="text-xs text-muted">{formatMoney(a.amountCents)}</div>
                    ) : null}
                    <div className="mt-1 text-xs text-muted">{a.reason}</div>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          {canWrite ? <TicketActions ticketId={detail.ticket.id} /> : null}
        </div>
      </div>
    </>
  );
}

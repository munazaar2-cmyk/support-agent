'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import type { PendingApprovalItem } from '@support-agent/db';
import { formatMoney } from '../../../lib/format.ts';
import {
  approveActionAction,
  approveReplyAction,
  batchDecideApprovalsAction,
  editActionAction,
  editReplyAction,
  rejectActionAction,
  rejectReplyAction,
  type ActionResult,
} from '../actions.ts';
import { Badge, Card, statusTone } from '../../../components/ui.tsx';

function useAction() {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const run = (fn: () => Promise<ActionResult>) => {
    setMessage(null);
    startTransition(async () => {
      const result = await fn();
      setMessage(result.message ?? (result.ok ? 'Done.' : 'Failed.'));
    });
  };
  return { pending, message, run };
}

function ActionCard({
  item,
  canDecide,
  selected,
  onToggle,
}: {
  item: PendingApprovalItem;
  canDecide: boolean;
  selected: boolean;
  onToggle: (id: string, kind: 'action' | 'reply', checked: boolean) => void;
}) {
  const { pending, message, run } = useAction();
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(item.amountCents?.toString() ?? '');
  const [plan, setPlan] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  const approve = () =>
    run(async () => {
      const result =
        item.kind === 'action'
          ? await approveActionAction(item.id)
          : await approveReplyAction(item.id);
      if (result.ok && item.kind === 'action') {
        return {
          ok: true,
          message: 'Approved — recorded. Execution is not connected yet, so the action will not run automatically.',
        };
      }
      return result;
    });

  return (
    <Card
      tabIndex={0}
      onKeyDown={e => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'a' || e.key === 'A') {
          e.preventDefault();
          if (canDecide) void approve();
        } else if (e.key === 'r' || e.key === 'R') {
          e.preventDefault();
          if (canDecide) setRejecting(v => !v);
        }
      }}
      className="outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          {canDecide ? (
            <input
              type="checkbox"
              aria-label={`Select ${item.ticketSubject}`}
              checked={selected}
              onChange={e => onToggle(item.id, item.kind, e.target.checked)}
              className="mt-1.5 h-4 w-4 accent-[var(--color-accent)]"
            />
          ) : null}
          <div>
            <Link href={`/tickets/${item.ticketId}`} className="font-medium text-accent hover:underline">
              {item.ticketSubject}
            </Link>
            <div className="text-xs text-muted">
              {item.customerDisplayName ?? item.customerRef}
              {item.customerDisplayName ? ` (${item.customerRef})` : ''}
            </div>
          </div>
        </div>
        <Badge tone={statusTone(item.status)}>{item.status}</Badge>
      </div>

      {item.customerMessage ? (
        <blockquote className="mt-2 rounded-lg border-l-2 border-line bg-bg px-3 py-2 text-sm text-muted">
          “{item.customerMessage}”
        </blockquote>
      ) : null}

      {item.kind === 'action' ? (
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted">Action</dt>
            <dd>{item.actionType}</dd>
          </div>
          {item.amountCents !== null ? (
            <div>
              <dt className="text-xs text-muted">Amount</dt>
              <dd>{formatMoney(item.amountCents)}</dd>
            </div>
          ) : null}
          {item.params && Object.keys(item.params).length > 0 ? (
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted">Parameters</dt>
              <dd>
                <code className="text-xs">{JSON.stringify(item.params)}</code>
              </dd>
            </div>
          ) : null}
          <div className="sm:col-span-2">
            <dt className="text-xs text-muted">Reason</dt>
            <dd>{item.reason}</dd>
          </div>
          {item.policyLine ? (
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted">Policy line</dt>
              <dd className="italic">{item.policyLine}</dd>
            </div>
          ) : null}
          {item.customerFacts ? (
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted">Customer facts used</dt>
              <dd className="text-xs">
                {[
                  item.customerFacts.planName ? `plan: ${item.customerFacts.planName}` : null,
                  item.customerFacts.subscriptionStatus
                    ? `subscription: ${item.customerFacts.subscriptionStatus}`
                    : null,
                  item.customerFacts.amountPaidCents !== null
                    ? `paid: ${formatMoney(item.customerFacts.amountPaidCents)}`
                    : null,
                  item.customerFacts.daysSincePayment !== null
                    ? `${item.customerFacts.daysSincePayment}d since payment`
                    : null,
                  item.customerFacts.usageLevel ? `usage: ${item.customerFacts.usageLevel}` : null,
                  item.customerFacts.priorRefundCount !== null
                    ? `prior refunds: ${item.customerFacts.priorRefundCount}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </dd>
            </div>
          ) : null}
          {item.hardLimitChecks && item.hardLimitChecks.length > 0 ? (
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted">Safety checks (cannot be overridden)</dt>
              <dd>
                <ul className="mt-0.5 space-y-0.5 text-xs">
                  {item.hardLimitChecks.map(check => (
                    <li key={check.label} className={check.passed ? 'text-success' : 'text-danger'}>
                      {check.passed ? '✓' : '✗'} {check.label}
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          ) : null}
        </dl>
      ) : (
        <div className="mt-3">
          <div className="text-xs text-muted">
            Reply via {item.channel}
          </div>
          <p className="mt-1 whitespace-pre-wrap text-sm">{item.body}</p>
        </div>
      )}

      {canDecide ? (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={() => void approve()}
            className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg disabled:opacity-50"
          >
            Approve
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => setEditing(v => !v)}
            className="rounded border border-line px-3 py-1.5 text-sm hover:bg-bg"
          >
            Edit
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => setRejecting(v => !v)}
            className="rounded border border-danger/50 px-3 py-1.5 text-sm text-danger hover:bg-danger/10"
          >
            Reject
          </button>
        </div>
      ) : null}

      {editing ? (
        <div className="mt-3 rounded border border-line p-3">
          {item.kind === 'action' ? (
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-sm">
                Amount (cents, lower only)
                <input
                  type="number"
                  min="0"
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                  className="mt-1 block w-32 rounded border border-line bg-bg px-2 py-1"
                />
              </label>
              <label className="text-sm">
                Plan target
                <input
                  type="text"
                  value={plan}
                  onChange={e => setPlan(e.target.value)}
                  className="mt-1 block w-40 rounded border border-line bg-bg px-2 py-1"
                />
              </label>
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  run(async () => {
                    const result = await editActionAction(item.id, {
                      ...(amount !== '' ? { amountCents: Number(amount) } : {}),
                      ...(plan !== '' ? { planTarget: plan } : {}),
                    });
                    if (result.ok) setEditing(false);
                    return result;
                  })
                }
                className="rounded bg-accent px-3 py-1.5 text-sm text-accent-fg"
              >
                Save edit
              </button>
            </div>
          ) : (
            <ReplyEditor item={item} pending={pending} run={run} onDone={() => setEditing(false)} />
          )}
        </div>
      ) : null}

      {rejecting ? (
        <div className="mt-3 flex items-end gap-2">
          <label className="flex-1 text-sm">
            Reason
            <input
              type="text"
              value={reason}
              onChange={e => setReason(e.target.value)}
              className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
            />
          </label>
          <button
            type="button"
            disabled={pending || reason.trim() === ''}
            onClick={() =>
              run(async () => {
                const result =
                  item.kind === 'action'
                    ? await rejectActionAction(item.id, reason)
                    : await rejectReplyAction(item.id, reason);
                if (result.ok) setRejecting(false);
                return result;
              })
            }
            className="rounded bg-danger px-3 py-1.5 text-sm text-white disabled:opacity-50"
          >
            Confirm reject
          </button>
        </div>
      ) : null}

      {message ? (
        <p role="status" className="mt-2 text-sm text-muted">
          {message}
        </p>
      ) : null}
      {canDecide ? (
        <p className="mt-2 text-xs text-muted">Keyboard: focus a card, press A to approve or R to reject.</p>
      ) : null}
    </Card>
  );
}

function ReplyEditor({
  item,
  pending,
  run,
  onDone,
}: {
  item: PendingApprovalItem;
  pending: boolean;
  run: (fn: () => Promise<ActionResult>) => void;
  onDone: () => void;
}) {
  const [body, setBody] = useState(item.body ?? '');
  return (
    <div>
      <label className="text-sm">
        Reply text
        <textarea
          value={body}
          onChange={e => setBody(e.target.value)}
          rows={6}
          className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1 text-sm"
        />
      </label>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            run(async () => {
              const result = await editReplyAction(item.id, body);
              if (result.ok) {
                const approved = await approveReplyAction(item.id);
                if (approved.ok) onDone();
                return approved;
              }
              return result;
            })
          }
          className="rounded bg-accent px-3 py-1.5 text-sm text-accent-fg"
        >
          Save &amp; send
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            run(async () => {
              const result = await editReplyAction(item.id, body);
              if (result.ok) onDone();
              return result;
            })
          }
          className="rounded border border-line px-3 py-1.5 text-sm"
        >
          Save draft
        </button>
      </div>
    </div>
  );
}

export function ApprovalList({
  items,
  canDecide,
}: {
  items: PendingApprovalItem[];
  canDecide: boolean;
}) {
  const [tab, setTab] = useState<'actions' | 'replies'>('actions');
  const [selected, setSelected] = useState<Map<string, 'action' | 'reply'>>(new Map());
  const [batchPending, startBatch] = useTransition();
  const [batchMessage, setBatchMessage] = useState<string | null>(null);
  const [batchRejecting, setBatchRejecting] = useState(false);
  const [batchReason, setBatchReason] = useState('');

  const actions = items.filter(i => i.kind === 'action');
  const replies = items.filter(i => i.kind === 'reply');
  const shown = tab === 'actions' ? actions : replies;
  const shownKeys = shown.map(i => `${i.kind}:${i.id}`);
  const allShownSelected = shownKeys.length > 0 && shownKeys.every(k => selected.has(k));

  const toggle = (id: string, kind: 'action' | 'reply', checked: boolean) => {
    setSelected(prev => {
      const next = new Map(prev);
      const key = `${kind}:${id}`;
      if (checked) next.set(key, kind);
      else next.delete(key);
      return next;
    });
  };

  const batch = (decision: 'approve' | 'reject') => {
    const chosen = [...selected.entries()].map(([key, kind]) => ({
      id: key.slice(key.indexOf(':') + 1),
      kind,
    }));
    if (chosen.length === 0) return;
    setBatchMessage(null);
    startBatch(async () => {
      const result = await batchDecideApprovalsAction(
        chosen,
        decision,
        decision === 'reject' ? batchReason : undefined,
      );
      setBatchMessage(result.message ?? (result.ok ? 'Done.' : 'Failed.'));
      if (result.ok) {
        setSelected(new Map());
        setBatchRejecting(false);
        setBatchReason('');
      }
    });
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'actions'}
          onClick={() => setTab('actions')}
          className={`rounded px-3 py-1.5 text-sm ${tab === 'actions' ? 'bg-accent text-accent-fg' : 'border border-line'}`}
        >
          Actions ({actions.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'replies'}
          onClick={() => setTab('replies')}
          className={`rounded px-3 py-1.5 text-sm ${tab === 'replies' ? 'bg-accent text-accent-fg' : 'border border-line'}`}
        >
          Replies ({replies.length})
        </button>
        {canDecide && selected.size > 0 ? (
          <div className="ml-auto flex flex-wrap items-center gap-2 rounded-lg border border-line bg-card px-3 py-1.5">
            <span className="text-sm text-muted">{selected.size} selected</span>
            <button
              type="button"
              disabled={batchPending}
              onClick={() => batch('approve')}
              className="rounded bg-accent px-3 py-1 text-sm font-medium text-accent-fg disabled:opacity-50"
            >
              Approve selected
            </button>
            <button
              type="button"
              disabled={batchPending}
              onClick={() => setBatchRejecting(v => !v)}
              className="rounded border border-danger/50 px-3 py-1 text-sm text-danger hover:bg-danger/10"
            >
              Reject selected
            </button>
            {batchRejecting ? (
              <>
                <input
                  type="text"
                  value={batchReason}
                  onChange={e => setBatchReason(e.target.value)}
                  placeholder="Reason (required)"
                  aria-label="Batch reject reason"
                  className="rounded border border-line bg-bg px-2 py-1 text-sm"
                />
                <button
                  type="button"
                  disabled={batchPending || batchReason.trim() === ''}
                  onClick={() => batch('reject')}
                  className="rounded bg-danger px-3 py-1 text-sm text-white disabled:opacity-50"
                >
                  Confirm
                </button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      {canDecide && shown.length > 0 ? (
        <label className="mb-3 flex items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={allShownSelected}
            onChange={e => {
              setSelected(prev => {
                const next = new Map(prev);
                for (const item of shown) {
                  const key = `${item.kind}:${item.id}`;
                  if (e.target.checked) next.set(key, item.kind);
                  else next.delete(key);
                }
                return next;
              });
            }}
            className="h-4 w-4 accent-[var(--color-accent)]"
          />
          Select all shown
        </label>
      ) : null}
      {batchMessage ? (
        <p role="status" className="mb-3 text-sm text-muted">
          {batchMessage}
        </p>
      ) : null}
      <div className="space-y-4">
        {shown.length === 0 ? (
          <p className="text-sm text-muted">Nothing in this tab.</p>
        ) : (
          shown.map(item => (
            <ActionCard
              key={`${item.kind}-${item.id}`}
              item={item}
              canDecide={canDecide}
              selected={selected.has(`${item.kind}:${item.id}`)}
              onToggle={toggle}
            />
          ))
        )}
      </div>
    </div>
  );
}

'use client';

import { useState, useTransition } from 'react';
import type { PendingReply } from '@support-agent/db';
import { approveReplyAction, editReplyAction, rejectReplyAction } from '../../actions.ts';
import { Badge, Card } from '../../../../components/ui.tsx';
import { formatDateTime } from '../../../../lib/format.ts';

function HeldReplyCard({ reply }: { reply: PendingReply }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [body, setBody] = useState(reply.body);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  const run = (fn: () => Promise<{ ok: boolean; message?: string }>) => {
    setMessage(null);
    startTransition(async () => {
      const result = await fn();
      setMessage(result.message ?? (result.ok ? 'Done.' : 'Failed.'));
    });
  };

  return (
    <div className="rounded border border-warn/50 bg-warn/5 p-3">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted">
          Held reply · {reply.channel} · {formatDateTime(reply.createdAt)}
        </span>
        <Badge tone="amber">waiting for approval</Badge>
      </div>
      <textarea
        value={body}
        onChange={e => setBody(e.target.value)}
        rows={4}
        aria-label="Held reply text"
        className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1 text-sm"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={pending || body.trim() === ''}
          onClick={() =>
            run(async () => {
              const saved = await editReplyAction(reply.id, body);
              if (!saved.ok) return saved;
              return approveReplyAction(reply.id);
            })
          }
          className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg disabled:opacity-50"
        >
          Save &amp; send
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setRejecting(v => !v)}
          className="rounded border border-danger/50 px-3 py-1.5 text-sm text-danger hover:bg-danger/10"
        >
          Reject
        </button>
        {rejecting ? (
          <>
            <input
              type="text"
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="Reason (required)"
              aria-label="Reject reason"
              className="rounded border border-line bg-bg px-2 py-1 text-sm"
            />
            <button
              type="button"
              disabled={pending || reason.trim() === ''}
              onClick={() =>
                run(async () => {
                  const result = await rejectReplyAction(reply.id, reason);
                  if (result.ok) setRejecting(false);
                  return result;
                })
              }
              className="rounded bg-danger px-3 py-1.5 text-sm text-white disabled:opacity-50"
            >
              Confirm
            </button>
          </>
        ) : null}
      </div>
      {message ? (
        <p role="status" className="mt-2 text-sm text-muted">
          {message}
        </p>
      ) : null}
    </div>
  );
}

export function HeldReplies({ replies }: { replies: PendingReply[] }) {
  if (replies.length === 0) return null;
  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold">Held replies</h2>
      <p className="mb-3 text-xs text-muted">
        The agent drafted these but your workspace requires approval before they are sent.
      </p>
      <div className="space-y-3">
        {replies.map(reply => (
          <HeldReplyCard key={reply.id} reply={reply} />
        ))}
      </div>
    </Card>
  );
}

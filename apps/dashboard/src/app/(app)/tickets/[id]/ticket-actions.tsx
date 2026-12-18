'use client';

import { useState, useTransition } from 'react';
import {
  addTicketNoteAction,
  rerunTicketAction,
  sendTicketReplyAction,
  setTicketStatusAction,
  setTicketTagAction,
} from '../../actions.ts';
import { Card } from '../../../../components/ui.tsx';

export function TicketActions({ ticketId }: { ticketId: string }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [reply, setReply] = useState('');

  const run = (fn: () => Promise<{ ok: boolean; message?: string }>) => {
    setMessage(null);
    startTransition(async () => {
      const result = await fn();
      setMessage(result.message ?? (result.ok ? 'Done.' : 'Failed.'));
      if (result.ok) setNote('');
    });
  };

  return (
    <Card>
      <h2 className="mb-3 text-sm font-semibold">Human actions</h2>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => run(() => setTicketStatusAction(ticketId, 'resolved'))}
          className="rounded border border-line px-3 py-1.5 text-sm hover:bg-bg"
        >
          Mark resolved
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => run(() => setTicketStatusAction(ticketId, 'open'))}
          className="rounded border border-line px-3 py-1.5 text-sm hover:bg-bg"
        >
          Reopen
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => run(() => rerunTicketAction(ticketId))}
          className="rounded border border-line px-3 py-1.5 text-sm hover:bg-bg"
        >
          Re-run agent
        </button>
      </div>
      <div className="mt-3">
        <label htmlFor="ticket-reply" className="text-sm font-medium">
          Reply to customer
        </label>
        <textarea
          id="ticket-reply"
          value={reply}
          onChange={e => setReply(e.target.value)}
          rows={3}
          placeholder="This message is sent to the customer through the ticket's channel."
          className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1 text-sm"
        />
        <button
          type="button"
          disabled={pending || reply.trim() === ''}
          onClick={() =>
            run(async () => {
              const result = await sendTicketReplyAction(ticketId, reply);
              if (result.ok) setReply('');
              return result;
            })
          }
          className="mt-2 rounded bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg disabled:opacity-50"
        >
          Send reply
        </button>
      </div>
      <div className="mt-3">
        <label htmlFor="ticket-note" className="text-sm">
          Internal note
        </label>
        <textarea
          id="ticket-note"
          value={note}
          onChange={e => setNote(e.target.value)}
          rows={3}
          className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1 text-sm"
        />
        <button
          type="button"
          disabled={pending || note.trim() === ''}
          onClick={() => run(() => addTicketNoteAction(ticketId, note))}
          className="mt-2 rounded bg-accent px-3 py-1.5 text-sm text-accent-fg disabled:opacity-50"
        >
          Add note
        </button>
      </div>
      <div className="mt-3 flex gap-2">
        <label className="text-sm">
          Set tag
          <select
            className="ml-2 rounded border border-line bg-bg px-2 py-1"
            defaultValue=""
            onChange={e => {
              if (e.target.value) {
                run(() => setTicketTagAction(ticketId, e.target.value));
                e.target.value = '';
              }
            }}
          >
            <option value="">Choose…</option>
            {['churn_risk', 'feature_request', 'bug', 'none'].map(t => (
              <option key={t} value={t}>
                {t.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </label>
      </div>
      {message ? (
        <p role="status" className="mt-2 text-sm text-muted">
          {message}
        </p>
      ) : null}
    </Card>
  );
}

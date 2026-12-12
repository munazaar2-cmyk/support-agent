'use client';

import { useState } from 'react';
import {
  approveAccessRequestAction,
  rejectAccessRequestAction,
  type ReviewResult,
} from './actions.ts';

export function ReviewControls({ requestId }: { requestId: string }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [result, setResult] = useState<ReviewResult | null>(null);
  const [copied, setCopied] = useState(false);

  async function run(kind: 'approve' | 'reject') {
    setBusy(kind);
    setResult(null);
    try {
      const res =
        kind === 'approve'
          ? await approveAccessRequestAction(requestId, note)
          : await rejectAccessRequestAction(requestId, note);
      setResult(res);
      if (res.ok) {
        setNote('');
      }
    } finally {
      setBusy(null);
    }
  }

  async function copyInvite() {
    if (!result?.inviteUrl) return;
    try {
      await navigator.clipboard.writeText(result.inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable; the link is still visible for manual copy.
    }
  }

  return (
    <div className="space-y-2">
      <input
        type="text"
        value={note}
        onChange={e => setNote(e.target.value)}
        maxLength={2000}
        placeholder="Note to the requester (optional)"
        className="w-full rounded border border-line bg-bg px-2 py-1 text-xs"
        aria-label="Review note"
      />
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void run('approve')}
          className="rounded bg-accent px-3 py-1 text-xs font-medium text-accent-fg disabled:opacity-50"
        >
          {busy === 'approve' ? 'Approving…' : 'Approve'}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void run('reject')}
          className="rounded border border-danger px-3 py-1 text-xs font-medium text-danger disabled:opacity-50"
        >
          {busy === 'reject' ? 'Rejecting…' : 'Reject'}
        </button>
      </div>
      {result && !result.ok ? (
        <p role="alert" className="text-xs text-danger">
          {result.message}
        </p>
      ) : null}
      {result?.inviteUrl ? (
        <div className="rounded border border-success/40 bg-success/10 p-2 text-xs">
          <p className="font-medium text-success">Approved — send this invite link:</p>
          <p className="mt-1 break-all font-mono">{result.inviteUrl}</p>
          <p className="mt-1 text-muted">
            Email sending is not configured yet — copy the link and send it yourself.
          </p>
          <button
            type="button"
            onClick={() => void copyInvite()}
            className="mt-2 rounded border border-line px-2 py-1 text-xs hover:bg-bg"
          >
            {copied ? 'Copied!' : 'Copy invite link'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

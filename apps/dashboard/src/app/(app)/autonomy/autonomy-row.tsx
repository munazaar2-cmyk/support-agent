'use client';

import { useState, useTransition } from 'react';
import type { AutonomyRow as AutonomyRowData } from '@support-agent/db';
import { setAutonomyAction } from '../actions.ts';

const HELP: Record<string, string> = {
  suggest: 'The agent drafts the action for a human to approve.',
  approve: 'The agent proposes it; a human approves before anything happens.',
  automatic: 'The agent acts on its own, still inside every policy limit.',
};

const GUARDED = new Set(['refund', 'cancellation']);

export function AutonomyRow({
  actionType,
  mode,
  canEdit,
}: {
  actionType: AutonomyRowData['actionType'];
  mode: AutonomyRowData['mode'];
  canEdit: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const choose = (next: string) => {
    setMessage(null);
    if (next === 'automatic' && GUARDED.has(actionType)) {
      setConfirming(true);
      return;
    }
    startTransition(async () => {
      const result = await setAutonomyAction(actionType, next, '');
      setMessage(result.ok ? null : (result.message ?? 'Failed.'));
    });
  };

  const confirm = () => {
    startTransition(async () => {
      const result = await setAutonomyAction(actionType, 'automatic', confirmText);
      if (result.ok) {
        setConfirming(false);
        setConfirmText('');
      } else {
        setMessage(result.message ?? 'Failed.');
      }
    });
  };

  return (
    <tr className="border-t border-line align-top">
      <td className="py-3 pr-4 font-medium">{actionType.replace(/_/g, ' ')}</td>
      <td className="py-3 pr-4">
        {canEdit ? (
          <select
            aria-label={`Mode for ${actionType}`}
            value={mode}
            disabled={pending}
            onChange={e => choose(e.target.value)}
            className="rounded border border-line bg-bg px-2 py-1"
          >
            <option value="suggest">suggest</option>
            <option value="approve">approve</option>
            <option value="automatic">automatic</option>
          </select>
        ) : (
          <span className="text-muted">{mode}</span>
        )}
        {confirming ? (
          <div className="mt-2 rounded border border-warn bg-warn/10 p-2 text-xs">
            <p>
              Automatic {actionType.replace(/_/g, ' ')} is a guarded setting. Type{' '}
              <code className="font-mono">{actionType}</code> to confirm.
            </p>
            <div className="mt-2 flex gap-2">
              <input
                aria-label="Confirmation"
                value={confirmText}
                onChange={e => setConfirmText(e.target.value)}
                className="rounded border border-line bg-bg px-2 py-1"
                placeholder={actionType}
              />
              <button
                type="button"
                disabled={pending || confirmText !== actionType}
                onClick={confirm}
                className="rounded bg-danger px-2 py-1 text-accent-fg disabled:opacity-50"
              >
                Enable automatic
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="rounded border border-line px-2 py-1"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}
        {message ? (
          <p role="alert" className="mt-1 text-xs text-danger">
            {message}
          </p>
        ) : null}
      </td>
      <td className="hidden py-3 text-xs text-muted sm:table-cell">{HELP[mode]}</td>
    </tr>
  );
}

'use client';

import { useState, useTransition } from 'react';
import { deleteDocAction, reingestDocAction } from '../actions.ts';

export function DocRowActions({
  documentId,
  source,
  canManage,
}: {
  documentId: string;
  source: string;
  canManage: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (!canManage) return null;

  return (
    <span className="inline-flex items-center gap-2">
      {source === 'url' ? (
        <button
          type="button"
          disabled={pending}
          className="text-xs text-accent hover:underline disabled:opacity-50"
          onClick={() =>
            startTransition(async () => {
              const result = await reingestDocAction(documentId);
              setMessage(result.message ?? (result.ok ? 'Queued.' : 'Failed.'));
            })
          }
        >
          Re-ingest
        </button>
      ) : null}
      {!confirming ? (
        <button
          type="button"
          className="text-xs text-red-600 hover:underline"
          onClick={() => setConfirming(true)}
        >
          Delete
        </button>
      ) : (
        <span className="inline-flex items-center gap-1">
          <button
            type="button"
            disabled={pending}
            className="text-xs font-medium text-red-600 hover:underline disabled:opacity-50"
            onClick={() =>
              startTransition(async () => {
                const result = await deleteDocAction(documentId);
                setMessage(result.message ?? (result.ok ? 'Deleted.' : 'Failed.'));
                if (result.ok) setConfirming(false);
              })
            }
          >
            Confirm delete
          </button>
          <button type="button" className="text-xs underline" onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </span>
      )}
      {message ? <span className="text-xs text-muted">{message}</span> : null}
    </span>
  );
}

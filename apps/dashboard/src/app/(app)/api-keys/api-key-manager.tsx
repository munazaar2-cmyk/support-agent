'use client';

import { useState, useTransition } from 'react';
import { createKeyAction, revokeKeyAction } from '../actions.ts';
import { Card } from '../../../components/ui.tsx';

interface ToolInfo {
  name: string;
  risk: 'read' | 'write';
}

export function CreateForm({ tools, isOwner }: { tools: ToolInfo[]; isOwner: boolean }) {
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'read' | 'write' | 'approver'>('read');
  const [selected, setSelected] = useState<string[]>([]);
  const [expiresDays, setExpiresDays] = useState('');
  const [approverConfirmed, setApproverConfirmed] = useState(false);
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const toggle = (tool: string) =>
    setSelected(s => (s.includes(tool) ? s.filter(t => t !== tool) : [...s, tool]));

  const create = () => {
    setMessage(null);
    setCreatedKey(null);
    startTransition(async () => {
      const result = await createKeyAction({
        name,
        kind,
        tools: selected,
        scopes: [],
        expiresDays: expiresDays.trim() === '' ? undefined : Number(expiresDays),
        approverConfirmed,
      });
      if (result.ok && result.data && typeof result.data === 'object') {
        const data = result.data as { key?: string };
        setCreatedKey(data.key ?? null);
        setName('');
        setSelected([]);
      } else {
        setMessage(result.message ?? 'Failed.');
      }
    });
  };

  return (
    <Card>
      <h2 className="mb-3 text-sm font-semibold">Create key</h2>
      <div className="space-y-3 text-sm">
        <label className="block text-xs">
          Name
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="ci-bot"
            className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
          />
        </label>
        <label className="block text-xs">
          Kind
          <select
            value={kind}
            onChange={e => setKind(e.target.value as typeof kind)}
            className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
          >
            <option value="read">read — call read-only tools</option>
            <option value="write">write — propose account actions</option>
            {isOwner ? <option value="approver">approver — approve actions (owner only)</option> : null}
          </select>
        </label>
        <fieldset className="text-xs">
          <legend className="mb-1">Tools</legend>
          <div className="max-h-40 space-y-1 overflow-auto rounded border border-line p-2">
            {tools.map(t => {
              const disabled =
                (kind === 'read' && t.risk === 'write') ||
                (kind === 'approver' && t.name !== 'approve_action') ||
                (kind !== 'approver' && t.name === 'approve_action');
              return (
                <label key={t.name} className={`flex items-center gap-2 ${disabled ? 'opacity-40' : ''}`}>
                  <input
                    type="checkbox"
                    checked={selected.includes(t.name)}
                    disabled={disabled}
                    onChange={() => toggle(t.name)}
                  />
                  <span className="font-mono">{t.name}</span>
                  <span className="text-muted">({t.risk})</span>
                </label>
              );
            })}
          </div>
          {kind === 'approver' && !selected.includes('approve_action') ? (
            <p className="mt-1 text-danger">Approver keys must include approve_action.</p>
          ) : null}
          {kind === 'write' && selected.includes('approve_action') ? (
            <p className="mt-1 text-danger">Write keys cannot include approve_action.</p>
          ) : null}
        </fieldset>
        <label className="block text-xs">
          Expires in days (blank = never)
          <input
            type="number"
            min={1}
            value={expiresDays}
            onChange={e => setExpiresDays(e.target.value)}
            className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
          />
        </label>
        {kind === 'approver' ? (
          <label className="flex items-start gap-2 text-xs">
            <input
              type="checkbox"
              checked={approverConfirmed}
              onChange={e => setApproverConfirmed(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I understand this key can approve account actions without a human in the loop.
            </span>
          </label>
        ) : null}
        <button
          type="button"
          disabled={
            pending ||
            name.trim() === '' ||
            selected.length === 0 ||
            (kind === 'approver' && !approverConfirmed)
          }
          onClick={create}
          className="rounded bg-accent px-3 py-1.5 text-accent-fg disabled:opacity-50"
        >
          Create key
        </button>
      </div>
      {createdKey ? (
        <div className="mt-3 rounded border border-warn bg-warn/10 p-2">
          <p className="text-xs font-medium">Copy this key now — it will never be shown again:</p>
          <code className="mt-1 block break-all font-mono text-xs">{createdKey}</code>
        </div>
      ) : null}
      {message ? (
        <p role="alert" className="mt-2 text-xs text-danger">{message}</p>
      ) : null}
    </Card>
  );
}

export function RevokeButton({
  prefix,
  isApprover,
  canApprove,
}: {
  prefix: string;
  isApprover: boolean;
  canApprove: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (isApprover && !canApprove) return null;

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="text-xs text-danger hover:underline"
      >
        Revoke
      </button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await revokeKeyAction(prefix);
            setMessage(result.ok ? 'Revoked.' : (result.message ?? 'Failed.'));
            setConfirming(false);
          })
        }
        className="rounded bg-danger px-2 py-0.5 text-accent-fg"
      >
        Confirm
      </button>
      <button type="button" onClick={() => setConfirming(false)} className="text-muted">
        Cancel
      </button>
      {message ? <span className="text-muted">{message}</span> : null}
    </span>
  );
}


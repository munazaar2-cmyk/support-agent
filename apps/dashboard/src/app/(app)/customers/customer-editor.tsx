'use client';

import { useState, useTransition } from 'react';
import type { CustomerListItem } from '@support-agent/db';
import { updateCustomerAction } from '../actions.ts';
import { formatDateTime, formatMoney } from '../../../lib/format.ts';

const STATUSES = ['active', 'trialing', 'past_due', 'paused', 'cancelled'] as const;

export function CustomerRowEditor({
  customer,
  canManage,
}: {
  customer: CustomerListItem;
  canManage: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [form, setForm] = useState({
    email: customer.email ?? '',
    displayName: customer.displayName ?? '',
    planName: customer.planName ?? '',
    subscriptionStatus: customer.subscriptionStatus ?? 'active',
  });

  const save = () => {
    setMessage(null);
    startTransition(async () => {
      const result = await updateCustomerAction(customer.customerRef, {
        email: form.email.trim() === '' ? null : form.email.trim(),
        displayName: form.displayName.trim() === '' ? null : form.displayName.trim(),
        planName: form.planName.trim() || undefined,
        subscriptionStatus: form.subscriptionStatus,
      });
      setMessage(result.ok ? 'Saved.' : (result.message ?? 'Failed.'));
      if (result.ok) setEditing(false);
    });
  };

  if (editing) {
    return (
      <tr className="border-t border-line bg-bg/50">
        <td colSpan={10} className="p-3">
          <div className="grid gap-2 text-xs sm:grid-cols-4">
            <label>
              Email
              <input
                value={form.email}
                onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
              />
            </label>
            <label>
              Display name
              <input
                value={form.displayName}
                onChange={e => setForm(f => ({ ...f, displayName: e.target.value }))}
                className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
              />
            </label>
            <label>
              Plan
              <input
                value={form.planName}
                onChange={e => setForm(f => ({ ...f, planName: e.target.value }))}
                className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
              />
            </label>
            <label>
              Status
              <select
                value={form.subscriptionStatus}
                onChange={e => setForm(f => ({ ...f, subscriptionStatus: e.target.value }))}
                className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
              >
                {STATUSES.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
          </div>
          <p className="mt-1 text-xs text-muted">
            Usage level and refund count are import-only fields for now.
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={save}
              className="rounded bg-accent px-3 py-1 text-accent-fg disabled:opacity-50"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded border border-line px-3 py-1"
            >
              Cancel
            </button>
            {message ? <span className="self-center text-xs text-muted">{message}</span> : null}
          </div>
        </td>
      </tr>
    );
  }

  return (
    <tr className="border-t border-line">
      <td className="py-2 pr-3 font-mono text-xs">{customer.customerRef}</td>
      <td className="py-2 pr-3">{customer.email ?? '—'}</td>
      <td className="py-2 pr-3">{customer.displayName ?? '—'}</td>
      <td className="py-2 pr-3">{customer.planName ?? '—'}</td>
      <td className="py-2 pr-3">{customer.subscriptionStatus ?? '—'}</td>
      <td className="py-2 pr-3 tabular-nums">
        {customer.amountPaidCents === null ? '—' : formatMoney(customer.amountPaidCents)}
      </td>
      <td className="py-2 pr-3 tabular-nums">
        {customer.daysSincePayment === null ? '—' : `${customer.daysSincePayment}d`}
      </td>
      <td className="py-2 pr-3 tabular-nums">{customer.priorRefundCount ?? '—'}</td>
      <td className="py-2 pr-3 text-xs text-muted">{formatDateTime(customer.updatedAt)}</td>
      {canManage ? (
        <td className="py-2 text-right">
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="text-xs text-accent hover:underline"
          >
            Edit
          </button>
        </td>
      ) : null}
    </tr>
  );
}

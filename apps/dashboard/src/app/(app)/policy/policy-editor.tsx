'use client';

import { useState, useTransition } from 'react';
// Import from the subpath, not the package index: the index pulls in the
// server env schema, which must never reach the client bundle.
import { PolicyConditionFieldSchema } from '@support-agent/core/policy';
import { Card } from '../../../components/ui.tsx';
import { savePolicyDraftAction } from '../actions.ts';

const FIELDS = PolicyConditionFieldSchema.options;
const OPERATORS = ['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'in', 'notIn'] as const;
const OUTCOMES = ['allow', 'deny', 'offer_retention', 'needs_human'] as const;

interface RuleRow {
  field: string;
  operator: string;
  value: string;
  outcome: string;
  priority: string;
  sourceLine: string;
}

const EMPTY_ROW: RuleRow = {
  field: 'actionType',
  operator: 'eq',
  value: '',
  outcome: 'needs_human',
  priority: '0',
  sourceLine: '',
};

function rowToRule(row: RuleRow): unknown {
  let value: unknown = row.value;
  if (row.operator === 'in' || row.operator === 'notIn') {
    value = row.value.split(',').map(s => s.trim()).filter(Boolean);
  } else if (!Number.isNaN(Number(row.value)) && row.value !== '') {
    value = Number(row.value);
  } else if (row.value === 'true' || row.value === 'false') {
    value = row.value === 'true';
  }
  return {
    priority: Number(row.priority) || 0,
    conditions: [{ field: row.field, operator: row.operator, value }],
    outcome: row.outcome,
    retentionOffers: [],
    sourceLine: row.sourceLine || `${row.field} ${row.operator} ${row.value} → ${row.outcome}`,
  };
}

export function PolicyEditor({
  initialRules,
}: {
  initialRules: {
    id?: string;
    sourceLine: string;
    outcome: string;
    priority: number;
    conditions: unknown;
    retentionOffers?: unknown;
  }[];
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [rows, setRows] = useState<RuleRow[]>(() =>
    initialRules.length > 0
      ? initialRules.map(r => {
          const cond = Array.isArray(r.conditions) ? (r.conditions[0] as Record<string, unknown> | undefined) : undefined;
          return {
            field: typeof cond?.field === 'string' ? cond.field : 'actionType',
            operator: typeof cond?.operator === 'string' ? cond.operator : 'eq',
            value: cond?.value === undefined ? '' : JSON.stringify(cond.value),
            outcome: r.outcome,
            priority: String(r.priority),
            sourceLine: r.sourceLine,
          };
        })
      : [EMPTY_ROW],
  );

  const update = (index: number, patch: Partial<RuleRow>) =>
    setRows(rs => rs.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  const save = () => {
    setMessage(null);
    startTransition(async () => {
      const rulesJson = JSON.stringify(rows.filter(r => r.sourceLine.trim() !== '' || r.value.trim() !== '').map(rowToRule));
      const result = await savePolicyDraftAction(rulesJson);
      setMessage(result.ok ? `Draft saved (v${(result.data as { version: number })?.version}). Activate it from the list.` : (result.message ?? 'Save failed.'));
    });
  };

  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold">Edit draft</h2>
      <p className="mb-3 text-xs text-muted">
        Saving creates a new draft version; the active policy is never edited in place.
      </p>
      <div className="space-y-2">
        {rows.map((row, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 rounded border border-line p-2 text-xs sm:grid-cols-6">
            <select
              aria-label="Field"
              value={row.field}
              onChange={e => update(i, { field: e.target.value })}
              className="rounded border border-line bg-bg px-1 py-1"
            >
              {FIELDS.map(f => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
            <select
              aria-label="Operator"
              value={row.operator}
              onChange={e => update(i, { operator: e.target.value })}
              className="rounded border border-line bg-bg px-1 py-1"
            >
              {OPERATORS.map(o => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
            <input
              aria-label="Value"
              placeholder="value"
              value={row.value}
              onChange={e => update(i, { value: e.target.value })}
              className="rounded border border-line bg-bg px-1 py-1"
            />
            <select
              aria-label="Outcome"
              value={row.outcome}
              onChange={e => update(i, { outcome: e.target.value })}
              className="rounded border border-line bg-bg px-1 py-1"
            >
              {OUTCOMES.map(o => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
            <input
              aria-label="Priority"
              type="number"
              value={row.priority}
              onChange={e => update(i, { priority: e.target.value })}
              className="rounded border border-line bg-bg px-1 py-1"
            />
            <input
              aria-label="Source line"
              placeholder="plain-English line"
              value={row.sourceLine}
              onChange={e => update(i, { sourceLine: e.target.value })}
              className="rounded border border-line bg-bg px-1 py-1 sm:col-span-5"
            />
          </div>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => setRows(rs => [...rs, { ...EMPTY_ROW }])}
          className="rounded border border-line px-3 py-1.5 text-sm hover:bg-bg"
        >
          Add rule
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={save}
          className="rounded bg-accent px-3 py-1.5 text-sm text-accent-fg disabled:opacity-50"
        >
          Save draft
        </button>
      </div>
      {message ? (
        <p role="status" className="mt-2 text-sm text-muted">{message}</p>
      ) : null}
    </Card>
  );
}

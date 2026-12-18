'use client';

import { useState, useTransition } from 'react';
import { Card, Badge } from '../../../components/ui.tsx';
import { testPolicyScenarioAction } from '../actions.ts';

export interface PolicyTestCustomer {
  customerRef: string;
  label: string;
}

export interface PolicyTestVersion {
  id: string;
  version: number;
  status: string;
}

interface ScenarioResult {
  result: 'approved' | 'rejected' | 'handoff';
  reasons: string[];
  winningSourceLine: string | null;
  decision: {
    winningRule: string | null;
    outcome: string;
    offers: Array<{ type: string }>;
    trace: Array<{ ruleId: string; matched: boolean; reason: string }>;
  };
}

const ACTION_LABELS: Record<string, string> = {
  password_reset: 'Password reset',
  plan_change: 'Plan change',
  refund: 'Refund',
  cancellation: 'Cancellation',
};

const RESULT_LABELS: Record<string, { label: string; tone: 'green' | 'red' | 'amber' }> = {
  approved: { label: 'Approved — the agent may do this', tone: 'green' },
  rejected: { label: 'Rejected — the agent must refuse', tone: 'red' },
  handoff: { label: 'Handed to a human', tone: 'amber' },
};

export function PolicyTestPanel({
  customers,
  policies,
}: {
  customers: PolicyTestCustomer[];
  policies: PolicyTestVersion[];
}) {
  const [pending, startTransition] = useTransition();
  const [customerRef, setCustomerRef] = useState('');
  const [policyId, setPolicyId] = useState(policies.find(p => p.status === 'active')?.id ?? policies[0]?.id ?? '');
  const [actionType, setActionType] = useState('refund');
  const [amount, setAmount] = useState('');
  const [message, setMessage] = useState('I want a refund for my last payment.');
  const [result, setResult] = useState<ScenarioResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = () => {
    setResult(null);
    setError(null);
    startTransition(async () => {
      const dollars = amount.trim() === '' ? null : Math.round(parseFloat(amount) * 100);
      if (dollars !== null && (!Number.isFinite(dollars) || dollars < 0)) {
        setError('Enter a valid amount in dollars, or leave it blank.');
        return;
      }
      const res = await testPolicyScenarioAction({
        customerRef: customerRef === '' ? null : customerRef,
        policyId,
        actionType,
        amountCents: dollars,
        reason: message.trim() === '' ? 'test request' : message.trim(),
      });
      if (res.ok) {
        setResult(res.data as ScenarioResult);
      } else {
        setError(res.message ?? 'Test failed.');
      }
    });
  };

  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold">Try a scenario</h2>
      <p className="mb-3 text-xs text-muted">
        See what the agent would decide for a customer request — nothing is created or sent.
      </p>
      <div className="space-y-2 text-xs">
        <label className="block">
          Customer
          <select
            value={customerRef}
            onChange={e => setCustomerRef(e.target.value)}
            className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1.5 text-sm"
          >
            <option value="">Sample customer (typical pro plan)</option>
            {customers.map(c => (
              <option key={c.customerRef} value={c.customerRef}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          Policy version
          <select
            value={policyId}
            onChange={e => setPolicyId(e.target.value)}
            className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1.5 text-sm"
          >
            {policies.map(p => (
              <option key={p.id} value={p.id}>
                v{p.version} ({p.status})
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            Request type
            <select
              value={actionType}
              onChange={e => setActionType(e.target.value)}
              className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1.5 text-sm"
            >
              {Object.entries(ACTION_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            Amount (optional, USD)
            <input
              value={amount}
              onChange={e => setAmount(e.target.value)}
              inputMode="decimal"
              placeholder="e.g. 49.00"
              className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1.5 text-sm"
            />
          </label>
        </div>
        <label className="block">
          Customer&apos;s message
          <textarea
            value={message}
            onChange={e => setMessage(e.target.value)}
            rows={2}
            className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1.5 text-sm"
          />
        </label>
        <button
          type="button"
          disabled={pending || policyId === ''}
          onClick={run}
          className="rounded bg-accent px-3 py-1.5 text-sm text-accent-fg disabled:opacity-50"
        >
          {pending ? 'Checking…' : 'See what the agent would do'}
        </button>
      </div>

      {error ? (
        <p role="alert" className="mt-3 rounded border border-danger/30 bg-danger/10 p-2 text-sm text-danger">
          {error}
        </p>
      ) : null}

      {result ? (
        <div className="mt-3 space-y-2 rounded border border-line p-3 text-sm">
          <div className="flex items-center gap-2">
            <Badge tone={RESULT_LABELS[result.result]?.tone ?? 'gray'}>
              {RESULT_LABELS[result.result]?.label ?? result.result}
            </Badge>
            <span className="text-xs text-muted">outcome: {result.decision.outcome.replace(/_/g, ' ')}</span>
          </div>
          {result.reasons.length > 0 ? (
            <ul className="list-disc pl-5 text-xs text-muted">
              {result.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          ) : null}
          {result.winningSourceLine ? (
            <p className="text-xs">
              <span className="font-medium">Policy line that decided it:</span> {result.winningSourceLine}
            </p>
          ) : null}
          <details className="text-xs">
            <summary className="cursor-pointer text-muted">Rule trace ({result.decision.trace.length} rules checked)</summary>
            <ul className="mt-1 space-y-1">
              {result.decision.trace.map(t => (
                <li key={t.ruleId} className={t.matched ? 'text-success' : 'text-muted'}>
                  {t.matched ? '✓' : '·'} {t.reason}
                </li>
              ))}
            </ul>
          </details>
        </div>
      ) : null}
    </Card>
  );
}

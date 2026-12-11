'use client';

import { useState, useTransition } from 'react';
import { Card } from '../../../components/ui.tsx';
import { testPolicyAction } from '../actions.ts';

const DEFAULT_FACTS = {
  planName: 'pro',
  amountPaidCents: 9900,
  daysSincePayment: 10,
  usageLevel: 'low',
  priorRefundCount: 0,
  subscriptionStatus: 'active',
  retentionOfferState: 'none',
};

export function PolicyTestPanel() {
  const [pending, startTransition] = useTransition();
  const [rulesJson, setRulesJson] = useState('');
  const [factsJson, setFactsJson] = useState(JSON.stringify(DEFAULT_FACTS, null, 2));
  const [proposalJson, setProposalJson] = useState(
    JSON.stringify({ actionType: 'refund', amountCents: 4900, reason: 'test' }, null, 2),
  );
  const [result, setResult] = useState<string | null>(null);

  const run = () => {
    setResult(null);
    startTransition(async () => {
      // Rules JSON is optional: empty means "no rules".
      const rules = rulesJson.trim() === '' ? '[]' : rulesJson;
      const res = await testPolicyAction(rules, factsJson, proposalJson);
      setResult(res.ok ? JSON.stringify(res.data, null, 2) : (res.message ?? 'Test failed.'));
    });
  };

  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold">Test this policy</h2>
      <p className="mb-3 text-xs text-muted">
        Evaluate sample facts against a rule set and see the trace.
      </p>
      <label className="block text-xs">
        Rules (JSON array, optional)
        <textarea
          value={rulesJson}
          onChange={e => setRulesJson(e.target.value)}
          rows={4}
          className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1 font-mono text-xs"
        />
      </label>
      <label className="mt-2 block text-xs">
        Facts (JSON)
        <textarea
          value={factsJson}
          onChange={e => setFactsJson(e.target.value)}
          rows={5}
          className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1 font-mono text-xs"
        />
      </label>
      <label className="mt-2 block text-xs">
        Proposal (JSON)
        <textarea
          value={proposalJson}
          onChange={e => setProposalJson(e.target.value)}
          rows={4}
          className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1 font-mono text-xs"
        />
      </label>
      <button
        type="button"
        disabled={pending}
        onClick={run}
        className="mt-3 rounded bg-accent px-3 py-1.5 text-sm text-accent-fg disabled:opacity-50"
      >
        Evaluate
      </button>
      {result ? (
        <pre className="mt-3 max-h-80 overflow-auto rounded bg-bg p-2 text-xs">{result}</pre>
      ) : null}
    </Card>
  );
}

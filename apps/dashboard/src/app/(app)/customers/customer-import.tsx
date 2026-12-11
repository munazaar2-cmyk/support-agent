'use client';

import { useState, useTransition } from 'react';
import { Card } from '../../../components/ui.tsx';
import { applyCustomersCsvAction, previewCustomersCsvAction } from '../actions.ts';

interface Preview {
  counts: { inserted: number; updated: number; unchanged: number };
  issues: { row: number; fields: string[] }[];
  totalIssues: number;
}

export function CustomerImport() {
  const [pending, startTransition] = useTransition();
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const doPreview = () => {
    setMessage(null);
    setPreview(null);
    startTransition(async () => {
      const result = await previewCustomersCsvAction(csv);
      if (result.ok && result.data) {
        setPreview(result.data as Preview);
      } else {
        setMessage(result.message ?? 'Preview failed.');
      }
    });
  };

  const doApply = () => {
    setMessage(null);
    startTransition(async () => {
      const result = await applyCustomersCsvAction(csv);
      if (result.ok) {
        const d = result.data as { inserted: number; updated: number; unchanged: number };
        setMessage(`Applied: ${d.inserted} inserted, ${d.updated} updated, ${d.unchanged} unchanged.`);
        setPreview(null);
        setCsv('');
      } else {
        setMessage(result.message ?? 'Apply failed.');
      }
    });
  };

  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold">Import customers</h2>
      <p className="mb-2 text-xs text-muted">
        Paste CSV or JSON. Preview first — invalid rows are reported by row number and field
        only, never their values.{ ' '}
        <a href="/customers-template.csv" className="text-accent hover:underline">
          Download template
        </a>
      </p>
      <textarea
        aria-label="Customer import data"
        value={csv}
        onChange={e => {
          setCsv(e.target.value);
          setPreview(null);
        }}
        rows={6}
        placeholder="customer_ref,email,display_name,plan_name,subscription_status,amount_paid_cents"
        className="block w-full rounded border border-line bg-bg px-2 py-1 font-mono text-xs"
      />
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={pending || csv.trim() === ''}
          onClick={doPreview}
          className="rounded border border-line px-3 py-1.5 text-sm hover:bg-bg disabled:opacity-50"
        >
          Preview
        </button>
        {preview ? (
          <button
            type="button"
            disabled={pending}
            onClick={doApply}
            className="rounded bg-accent px-3 py-1.5 text-sm text-accent-fg disabled:opacity-50"
          >
            Apply import
          </button>
        ) : null}
      </div>
      {preview ? (
        <div className="mt-3 rounded border border-line p-2 text-xs">
          <p>
            {preview.counts.inserted} new · {preview.counts.updated} updated ·{' '}
            {preview.counts.unchanged} unchanged
            {preview.totalIssues > 0 ? ` · ${preview.totalIssues} invalid rows skipped` : ''}
          </p>
          {preview.issues.length > 0 ? (
            <ul className="mt-1 max-h-32 overflow-auto">
              {preview.issues.map((issue, i) => (
                <li key={i}>
                  row {issue.row}: {issue.fields.join(', ')}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {message ? (
        <p role="status" className="mt-2 text-xs text-muted">{message}</p>
      ) : null}
    </Card>
  );
}

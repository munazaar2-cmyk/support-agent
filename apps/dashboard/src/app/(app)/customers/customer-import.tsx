'use client';

import { useState, useTransition } from 'react';
import { Card } from '../../../components/ui.tsx';
import {
  applyCustomersCsvAction,
  detectCustomerColumnsAction,
  previewCustomersCsvAction,
} from '../actions.ts';

interface Preview {
  counts: { inserted: number; updated: number; unchanged: number };
  issues: { row: number; fields: string[] }[];
  totalIssues: number;
}

interface ColumnInfo {
  columns: string[];
  suggested: Record<string, string>;
  fields: string[];
  required: string[];
}

export function CustomerImport() {
  const [pending, startTransition] = useTransition();
  const [csv, setCsv] = useState('');
  const [columns, setColumns] = useState<ColumnInfo | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const reset = () => {
    setPreview(null);
    setMessage(null);
  };

  const doDetect = () => {
    reset();
    setColumns(null);
    startTransition(async () => {
      const result = await detectCustomerColumnsAction(csv);
      if (result.ok && result.data) {
        const info = result.data as ColumnInfo;
        setColumns(info);
        setMapping(info.suggested);
      } else {
        setMessage(result.message ?? 'Could not read the file.');
      }
    });
  };

  const effectiveMapping = (): Record<string, string> | undefined => {
    if (!columns) return undefined;
    // Every shown column gets an explicit target; '' means "drop this column".
    const entries = columns.columns.map(column => [
      column,
      mapping[column] === undefined || mapping[column] === '' ? '-' : mapping[column],
    ]);
    return Object.fromEntries(entries);
  };

  const doPreview = () => {
    reset();
    startTransition(async () => {
      const result = await previewCustomersCsvAction(csv, effectiveMapping());
      if (result.ok && result.data) {
        setPreview(result.data as Preview);
      } else {
        setMessage(result.message ?? 'Preview failed.');
      }
    });
  };

  const doApply = () => {
    reset();
    startTransition(async () => {
      const result = await applyCustomersCsvAction(csv, effectiveMapping());
      if (result.ok) {
        const d = result.data as { inserted: number; updated: number; unchanged: number };
        setMessage(`Applied: ${d.inserted} inserted, ${d.updated} updated, ${d.unchanged} unchanged.`);
        setPreview(null);
        setColumns(null);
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
          reset();
          setColumns(null);
        }}
        rows={6}
        placeholder="customer_ref,email,display_name,plan_name,subscription_status,amount_paid_cents"
        className="block w-full rounded border border-line bg-bg px-2 py-1 font-mono text-xs"
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending || csv.trim() === ''}
          onClick={doDetect}
          className="rounded border border-line px-3 py-1.5 text-sm hover:bg-bg disabled:opacity-50"
        >
          {columns ? 'Re-read columns' : 'Read columns'}
        </button>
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

      {columns ? (
        <div className="mt-3 rounded border border-line p-3">
          <h3 className="text-sm font-medium">Match your columns</h3>
          <p className="mt-0.5 text-xs text-muted">
            Each column in your file maps to a field we understand. Required:{' '}
            {columns.required.join(', ')}.
          </p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="py-1 pr-3 font-medium">Your column</th>
                  <th className="py-1 font-medium">Means</th>
                </tr>
              </thead>
              <tbody>
                {columns.columns.map(column => (
                  <tr key={column} className="border-t border-line">
                    <td className="py-1.5 pr-3 font-mono text-xs">{column}</td>
                    <td className="py-1.5">
                      <select
                        aria-label={`Field for column ${column}`}
                        value={mapping[column] ?? ''}
                        onChange={e => {
                          setMapping(prev => ({ ...prev, [column]: e.target.value }));
                          reset();
                        }}
                        className="rounded border border-line bg-bg px-2 py-1 text-sm"
                      >
                        <option value="">Ignore this column</option>
                        {columns.fields.map(field => (
                          <option key={field} value={field}>
                            {field}
                            {columns.required.includes(field) ? ' (required)' : ''}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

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

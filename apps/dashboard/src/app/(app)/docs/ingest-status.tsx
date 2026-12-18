'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import type { IngestJobSummary } from '@support-agent/db';
import { Badge, Card, statusTone } from '../../../components/ui.tsx';
import { formatDateTime } from '../../../lib/format.ts';

const POLL_MS = 4000;

export function IngestStatus({ jobs }: { jobs: IngestJobSummary[] }) {
  const router = useRouter();
  const active = jobs.some(j => j.status === 'queued' || j.status === 'running');

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [active, router]);

  if (jobs.length === 0) return null;

  return (
    <Card>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Ingestion activity</h2>
        {active ? (
          <span className="flex items-center gap-1.5 text-xs text-muted" role="status">
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-warn" />
            Updating…
          </span>
        ) : null}
      </div>
      <ul className="space-y-2">
        {jobs.map(job => (
          <li key={job.id} className="rounded border border-line p-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-xs text-muted">
                  {job.urls.length > 0
                    ? job.urls.map(u => {
                        try {
                          return new URL(u).hostname + new URL(u).pathname;
                        } catch {
                          return u;
                        }
                      }).join(', ')
                    : 'Document import'}
                  {job.docKind === 'extra' ? ' · extra material' : ''}
                </div>
                <div className="text-xs text-muted">{formatDateTime(job.createdAt)}</div>
              </div>
              <Badge tone={statusTone(job.status)}>{job.status}</Badge>
            </div>
            {job.status === 'running' ? (
              <div className="mt-2 h-1.5 overflow-hidden rounded bg-line">
                <div className="h-full w-1/3 animate-pulse rounded bg-accent" />
              </div>
            ) : null}
            {job.lastError ? (
              <p className="mt-1 text-xs text-danger">{job.lastError}</p>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

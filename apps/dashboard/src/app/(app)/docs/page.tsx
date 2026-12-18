import { listDocuments, listRecentIngestJobs, type DocumentSummary } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { Badge, Card, EmptyState, PageHeader } from '../../../components/ui.tsx';
import { formatDateTime } from '../../../lib/format.ts';
import { DocsForms } from './docs-forms.tsx';
import { DocRowActions } from './doc-row-actions.tsx';
import { IngestStatus } from './ingest-status.tsx';

function DocTable({
  documents,
  canManage,
}: {
  documents: DocumentSummary[];
  canManage: boolean;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted">
            <th className="py-1">Title</th>
            <th>Source</th>
            <th>Status</th>
            <th>Chunks</th>
            <th>Updated</th>
            {canManage ? <th /> : null}
          </tr>
        </thead>
        <tbody>
          {documents.map(d => (
            <tr key={d.id} className="border-t border-line">
              <td className="max-w-xs">
                <div className="truncate font-medium">{d.title}</div>
                <div className="truncate font-mono text-xs text-muted">{d.urlOrPath}</div>
              </td>
              <td className="py-2 pr-3">
                <Badge tone={d.source === 'url' ? 'blue' : 'gray'}>{d.source}</Badge>
              </td>
              <td className="py-2 pr-3">
                {d.chunkCount > 0 ? (
                  <Badge tone="green">ready</Badge>
                ) : (
                  <Badge tone="amber">no chunks</Badge>
                )}
              </td>
              <td className="py-2 pr-3">{d.chunkCount}</td>
              <td className="py-2 pr-3 text-xs text-muted">{formatDateTime(d.updatedAt)}</td>
              {canManage ? (
                <td className="py-2">
                  <DocRowActions documentId={d.id} source={d.source} canManage={canManage} />
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function DocsPage() {
  const ctx = await requireSession();
  const documents = await listDocuments(ctx.tenantId);
  const ingestJobs = await listRecentIngestJobs(ctx.tenantId);
  const canManage = ctx.role === 'admin' || ctx.role === 'owner';
  const primary = documents.filter(d => d.kind === 'primary');
  const extra = documents.filter(d => d.kind === 'extra');

  return (
    <>
      <PageHeader
        title="Docs"
        subtitle="The knowledge base the agent searches before answering."
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <IngestStatus jobs={ingestJobs} />
          <Card>
            <h2 className="mb-3 text-sm font-semibold">Documents</h2>
            {primary.length === 0 ? (
              <EmptyState>
                No documents yet. Add files, paste URLs or a help-center link on the right — the agent
                can only answer from what you give it.
              </EmptyState>
            ) : (
              <DocTable documents={primary} canManage={canManage} />
            )}
          </Card>

          <Card>
            <h2 className="mb-1 text-sm font-semibold">Other material</h2>
            <p className="mb-3 text-xs text-muted">
              Extra FAQs, policies or notes. These are searchable by the agent but kept separate from
              your main docs.
            </p>
            {extra.length === 0 ? (
              <p className="text-sm text-muted">Nothing here yet.</p>
            ) : (
              <DocTable documents={extra} canManage={canManage} />
            )}
          </Card>
        </div>
        <div className="min-w-0 space-y-6">
          {canManage ? <DocsForms /> : null}
        </div>
      </div>
    </>
  );
}

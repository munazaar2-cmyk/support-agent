import { listDocuments } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { Badge, Card, EmptyState, PageHeader } from '../../../components/ui.tsx';
import { formatDateTime } from '../../../lib/format.ts';
import { DocsForms } from './docs-forms.tsx';

export default async function DocsPage() {
  const ctx = await requireSession();
  const documents = await listDocuments(ctx.tenantId);
  const canManage = ctx.role === 'admin' || ctx.role === 'owner';

  return (
    <>
      <PageHeader
        title="Docs"
        subtitle="The knowledge base the agent searches before answering."
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <Card>
            <h2 className="mb-3 text-sm font-semibold">Documents</h2>
            {documents.length === 0 ? (
              <EmptyState>No documents ingested yet.</EmptyState>
            ) : (
              <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted">
                    <th className="py-1">Title</th>
                    <th>Source</th>
                    <th>Chunks</th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {documents.map(d => (
                    <tr key={d.id} className="border-t border-line">
                      <td className="max-w-xs truncate py-2 pr-3">{d.title}</td>
                      <td className="py-2 pr-3">
                        <Badge tone={d.source === 'url' ? 'blue' : 'gray'}>{d.source}</Badge>
                        {d.kind === 'extra' ? (
                          <Badge tone="amber">extra</Badge>
                        ) : null}
                        <span className="ml-2 font-mono text-xs text-muted">
                          {d.urlOrPath}
                        </span>
                      </td>
                      <td className="py-2 pr-3">{d.chunkCount}</td>
                      <td className="py-2 text-xs text-muted">{formatDateTime(d.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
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

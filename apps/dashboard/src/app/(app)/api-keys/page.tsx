import { listApiKeys, createSupportToolRegistry, FakeEmbedder } from '@support-agent/db';
import { FakeAccountProvider, FakeExecutor } from '@support-agent/executors';
import { requireSession } from '../../../lib/auth.ts';
import { Badge, Card, EmptyState, PageHeader } from '../../../components/ui.tsx';
import { formatDateTime } from '../../../lib/format.ts';
import { CreateForm, RevokeButton } from './api-key-manager.tsx';

export default async function ApiKeysPage() {
  const ctx = await requireSession();
  const keys = await listApiKeys(ctx.tenantId);
  const registry = createSupportToolRegistry({
    accountProvider: new FakeAccountProvider(),
    executor: new FakeExecutor(),
    embedder: new FakeEmbedder(),
  });
  const tools = registry.list().map(t => ({ name: t.name, risk: t.risk }));
  const isOwner = ctx.role === 'owner';
  const canManage = ctx.role === 'admin' || ctx.role === 'owner';

  return (
    <>
      <PageHeader
        title="API and MCP"
        subtitle="Programmatic access for your own tools. Keys are shown once at creation."
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <Card>
            <h2 className="mb-3 text-sm font-semibold">Keys</h2>
            {keys.length === 0 ? (
              <EmptyState>No API keys yet.</EmptyState>
            ) : (
              <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted">
                    <th className="py-1">Name</th>
                    <th>Prefix</th>
                    <th>Kind</th>
                    <th>Tools</th>
                    <th>Last used</th>
                    <th>Expires</th>
                    <th>Status</th>
                    {canManage ? <th /> : null}
                  </tr>
                </thead>
                <tbody>
                  {keys.map(k => (
                    <tr key={k.id} className="border-t border-line">
                      <td className="py-2 pr-3">{k.name}</td>
                      <td className="py-2 pr-3 font-mono text-xs">{k.prefix}…</td>
                      <td className="py-2 pr-3">
                        <Badge tone={k.kind === 'approver' ? 'amber' : 'blue'}>{k.kind}</Badge>
                      </td>
                      <td className="max-w-40 truncate py-2 pr-3 text-xs text-muted">
                        {k.allowedTools.join(', ')}
                        {k.scopes.length > 0 ? ` · scopes: ${k.scopes.join(', ')}` : ''}
                      </td>
                      <td className="py-2 pr-3 text-xs text-muted">
                        {k.lastUsedAt ? formatDateTime(k.lastUsedAt.toISOString()) : 'never'}
                      </td>
                      <td className="py-2 pr-3 text-xs text-muted">
                        {k.expiresAt ? formatDateTime(k.expiresAt.toISOString()) : '—'}
                      </td>
                      <td className="py-2 pr-3">
                        <Badge tone={k.revokedAt ? 'red' : 'green'}>
                          {k.revokedAt ? 'revoked' : 'active'}
                        </Badge>
                      </td>
                      {canManage && !k.revokedAt ? (
                        <td className="py-2 text-right">
                          <RevokeButton
                            prefix={k.prefix}
                            isApprover={k.kind === 'approver'}
                            canApprove={isOwner}
                          />
                        </td>
                      ) : canManage ? (
                        <td />
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </Card>
        </div>
        <div className="min-w-0 space-y-6">
          {canManage ? (
            <CreateForm tools={tools} isOwner={isOwner} />
          ) : (
            <Card>
              <p className="text-sm text-muted">
                Only admins and owners can manage API keys.
              </p>
            </Card>
          )}
          <McpHelp />
        </div>
      </div>
    </>
  );
}

function McpHelp() {
  return (
    <Card>
      <h2 className="mb-2 text-sm font-semibold">Connect over MCP</h2>
      <p className="mb-2 text-xs text-muted">
        The MCP endpoint is <code className="font-mono">/mcp</code> on the API host. See{' '}
        <code>docs/MCP.md</code> for the full reference.
      </p>
      <p className="mb-1 text-xs font-medium">Claude Desktop / Cursor snippet</p>
      <pre className="overflow-x-auto rounded bg-bg p-2 text-xs">{`{
  "mcpServers": {
    "support-agent": {
      "url": "https://<your-api-host>/mcp",
      "headers": { "Authorization": "Bearer sa_live_..." }
    }
  }
}`}</pre>
      <p className="mt-2 text-xs text-muted">
        Read keys can call read tools; write keys can propose actions; approver keys (owner
        only) can call <code>approve_action</code>.
      </p>
    </Card>
  );
}

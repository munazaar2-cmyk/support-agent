import { listPolicies, getPolicyRules, listCustomers, loadActivePolicy } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { Badge, Card, EmptyState, PageHeader } from '../../../components/ui.tsx';
import { formatDateTime } from '../../../lib/format.ts';
import { PolicyEditor } from './policy-editor.tsx';
import { PolicyTestPanel } from './policy-test.tsx';
import { activatePolicyFormAction, restorePolicyVersionFormAction } from '../actions.ts';
import { DEFAULT_POLICY_LINES } from '@support-agent/core';

export default async function PolicyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireSession();
  const params = await searchParams;
  const viewId = typeof params.view === 'string' ? params.view : null;
  const canEdit = ctx.role === 'admin' || ctx.role === 'owner';
  const canActivate = ctx.role === 'owner';

  const [policies, active, customers] = await Promise.all([
    listPolicies(ctx.tenantId),
    loadActivePolicy(ctx.tenantId),
    listCustomers(ctx.tenantId, { limit: 200 }),
  ]);
  const viewed = viewId ? policies.find(p => p.id === viewId) : null;
  const shown = viewed ?? policies.find(p => p.status === 'active') ?? policies[0] ?? null;
  const rules = shown ? await getPolicyRules(ctx.tenantId, shown.id) : [];

  return (
    <>
      <PageHeader
        title="Policy"
        subtitle="The written rules the agent must follow. Hard limits cannot be overridden."
      />

      <Card className="mb-6">
        <h2 className="mb-2 text-sm font-semibold">Hard limits (cannot be overridden)</h2>
        <ul className="list-disc pl-5 text-sm text-muted">
          <li>A refund can never exceed the amount the customer paid.</li>
          <li>No action on a cancelled subscription.</li>
          <li>One refund per policy window.</li>
          <li>No negative amounts.</li>
        </ul>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="min-w-0 space-y-6">
          <Card>
            <h2 className="mb-3 text-sm font-semibold">
              {shown ? `Policy v${shown.version} (${shown.status})` : 'No policy'}
            </h2>
            {shown ? (
              <>
                <ul className="space-y-2">
                  {rules.map(rule => (
                    <li key={rule.id} className="rounded border border-line p-2 text-sm">
                      <div className="flex items-center justify-between">
                        <Badge>{rule.outcome.replace(/_/g, ' ')}</Badge>
                        <span className="text-xs text-muted">priority {rule.priority}</span>
                      </div>
                      <p className="mt-1 text-xs text-muted">{rule.sourceLine}</p>
                      <code className="mt-1 block overflow-x-auto text-xs">
                        {JSON.stringify(rule.conditions)}
                      </code>
                    </li>
                  ))}
                </ul>
                {canActivate && shown.status !== 'active' ? (
                  <form action={activatePolicyFormAction} className="mt-4">
                    <input type="hidden" name="policyId" value={shown.id} />
                    <button
                      type="submit"
                      className="rounded bg-accent px-3 py-1.5 text-sm text-accent-fg"
                    >
                      Activate this version
                    </button>
                  </form>
                ) : null}
              </>
            ) : (
              <EmptyState>No policies yet.</EmptyState>
            )}
          </Card>

          <Card>
            <h2 className="mb-2 text-sm font-semibold">Versions</h2>
            <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="py-1">Version</th>
                  <th>Status</th>
                  <th>Rules</th>
                  <th>Updated</th>
                  {canEdit ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {policies.map(p => (
                  <tr key={p.id} className="border-t border-line">
                    <td className="py-1">
                      <a href={`/policy?view=${p.id}`} className="text-accent hover:underline">
                        v{p.version}
                      </a>
                    </td>
                    <td>{p.status}</td>
                    <td>{p.ruleCount}</td>
                    <td className="text-muted">{formatDateTime(p.updatedAt)}</td>
                    {canEdit ? (
                      <td className="py-1 text-right">
                        {p.status !== 'draft' ? (
                          <form action={restorePolicyVersionFormAction}>
                            <input type="hidden" name="policyId" value={p.id} />
                            <button
                              type="submit"
                              className="rounded border border-line px-2 py-0.5 text-xs hover:bg-bg"
                              title="Copy this version's rules into a new draft"
                            >
                              Restore as draft
                            </button>
                          </form>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          {active ? (
            <Card>
              <h2 className="mb-2 text-sm font-semibold">Active policy lines</h2>
              <ol className="list-decimal pl-5 text-sm">
                {DEFAULT_POLICY_LINES.map((line, i) => (
                  <li key={i} className="mb-1">
                    {line}
                  </li>
                ))}
              </ol>
            </Card>
          ) : null}
          {canEdit ? (
            <>
              <PolicyEditor initialRules={rules} />
              <PolicyTestPanel
                customers={customers.map(c => ({
                  customerRef: c.customerRef,
                  label:
                    c.email ??
                    c.displayName ??
                    c.customerRef,
                }))}
                policies={policies.map(p => ({ id: p.id, version: p.version, status: p.status }))}
              />
            </>
          ) : (
            <Card>
              <p className="text-sm text-muted">
                You have read-only access. Ask an admin or owner to edit the policy.
              </p>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

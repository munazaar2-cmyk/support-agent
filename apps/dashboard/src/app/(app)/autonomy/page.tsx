import { getChannelDashboard, listAutonomySettings } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { Card, PageHeader } from '../../../components/ui.tsx';
import { AutonomyRow } from './autonomy-row.tsx';
import { AutonomyReplies } from './autonomy-replies.tsx';

export default async function AutonomyPage() {
  const ctx = await requireSession();
  const [rows, channel] = await Promise.all([
    listAutonomySettings(ctx.tenantId),
    getChannelDashboard(ctx.tenantId),
  ]);
  const canEdit = ctx.role === 'owner';

  return (
    <>
      <PageHeader
        title="Autonomy"
        subtitle="How much the agent may do without a human. Automatic still follows every policy limit; the agent never executes anything outside policy."
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="min-w-0 space-y-6">
          <Card>
            <h2 className="mb-3 text-sm font-semibold">Account actions</h2>
            <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="py-2">Action</th>
                  <th>Mode</th>
                  <th className="hidden text-muted sm:table-cell">What it means</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <AutonomyRow
                    key={row.actionType}
                    actionType={row.actionType}
                    mode={row.mode}
                    canEdit={canEdit}
                  />
                ))}
              </tbody>
            </table>
            </div>
          </Card>
          <Card>
            <h2 className="mb-2 text-sm font-semibold">Hard limits (cannot be changed)</h2>
            <ul className="list-disc pl-5 text-sm text-muted">
              <li>A refund can never exceed the amount the customer paid.</li>
              <li>No account action on a cancelled subscription.</li>
              <li>One refund per policy window.</li>
              <li>No negative amounts, ever.</li>
            </ul>
          </Card>
        </div>
        <div className="min-w-0">
          <AutonomyReplies channel={channel} canEdit={canEdit} />
        </div>
      </div>
      {!canEdit ? (
        <p className="mt-3 text-xs text-muted">
          Only the workspace owner can change autonomy settings.
        </p>
      ) : null}
    </>
  );
}

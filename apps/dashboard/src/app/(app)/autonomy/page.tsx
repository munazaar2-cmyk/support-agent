import { listAutonomySettings } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { Card, PageHeader } from '../../../components/ui.tsx';
import { AutonomyRow } from './autonomy-row.tsx';

export default async function AutonomyPage() {
  const ctx = await requireSession();
  const rows = await listAutonomySettings(ctx.tenantId);
  const canEdit = ctx.role === 'owner';

  return (
    <>
      <PageHeader
        title="Autonomy"
        subtitle="How much the agent may do without a human. Automatic still follows every policy limit; the agent never executes anything outside policy."
      />
      <Card>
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
      {!canEdit ? (
        <p className="mt-3 text-xs text-muted">
          Only the workspace owner can change autonomy settings.
        </p>
      ) : null}
    </>
  );
}

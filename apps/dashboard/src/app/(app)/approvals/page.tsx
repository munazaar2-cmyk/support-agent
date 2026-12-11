import { listPendingApprovals } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { PageHeader, EmptyState } from '../../../components/ui.tsx';
import { ApprovalList } from './approval-list.tsx';

export default async function ApprovalsPage() {
  const ctx = await requireSession();
  const items = await listPendingApprovals(ctx.tenantId);
  const canDecide = ctx.role === 'admin' || ctx.role === 'owner';

  return (
    <>
      <PageHeader
        title="Approvals"
        subtitle="Actions and replies waiting for a human decision."
      />
      {items.length === 0 ? (
        <EmptyState>Nothing waiting. The agent will show up here when it needs you.</EmptyState>
      ) : (
        <ApprovalList items={items} canDecide={canDecide} />
      )}
    </>
  );
}

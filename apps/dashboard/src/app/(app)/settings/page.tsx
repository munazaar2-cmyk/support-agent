import {
  getChannelDashboard,
  getTenantProfile,
  listMembers,
} from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { PageHeader } from '../../../components/ui.tsx';
import { SettingsForms } from './settings-forms.tsx';

export default async function SettingsPage() {
  const ctx = await requireSession();
  const [profile, members, channel] = await Promise.all([
    getTenantProfile(ctx.tenantId),
    listMembers(ctx.tenantId),
    getChannelDashboard(ctx.tenantId),
  ]);
  const canManage = ctx.role === 'owner';
  const isOwner = ctx.role === 'owner';

  return (
    <>
      <PageHeader
        title="Settings"
        subtitle="Company details, team, spend limits, and workspace controls."
      />
      <SettingsForms
        profile={profile}
        members={members}
        dailyCapUsd={
          channel.dailyCostCapMicro === null
            ? null
            : channel.dailyCostCapMicro / 1_000_000
        }
        launchStatus={profile.launchStatus}
        currentUserId={ctx.user.id}
        canManage={canManage}
        isOwner={isOwner}
      />
    </>
  );
}

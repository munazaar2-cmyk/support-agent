import { getChannelDashboard } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { Card, PageHeader } from '../../../components/ui.tsx';
import { ChannelForms } from './channel-forms.tsx';

export default async function ChannelsPage() {
  const ctx = await requireSession();
  const channel = await getChannelDashboard(ctx.tenantId);
  const canManage = ctx.role === 'owner';
  const emailConfigured = Boolean(process.env.POSTMARK_SERVER_TOKEN);

  return (
    <>
      <PageHeader
        title="Channels"
        subtitle="How customers reach the agent: the chat widget and inbound email."
      />
      {!channel.configured ? (
        <Card>
          <p className="text-sm">
            Channels are not initialized for this workspace yet. Run{' '}
            <code className="rounded bg-bg px-1">pnpm channels:init</code> (see{' '}
            <code>docs/MANUAL_STEPS.md</code>) to create the widget key and email
            credentials.
          </p>
        </Card>
      ) : (
        <ChannelForms channel={channel} canManage={canManage} emailConfigured={emailConfigured} />
      )}
    </>
  );
}

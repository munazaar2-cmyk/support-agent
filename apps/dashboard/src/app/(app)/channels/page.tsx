import { getChannelDashboard, getTenantProfile } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { dashboardEnv } from '../../../lib/env.ts';
import { Badge, Card, PageHeader } from '../../../components/ui.tsx';
import { ChannelForms } from './channel-forms.tsx';
import { LaunchPauseButton } from './launch-pause.tsx';

export default async function ChannelsPage() {
  const ctx = await requireSession();
  const [channel, profile] = await Promise.all([
    getChannelDashboard(ctx.tenantId),
    getTenantProfile(ctx.tenantId),
  ]);
  const canManage = ctx.role === 'owner';
  const isOwner = ctx.role === 'owner';
  const emailConfigured = Boolean(process.env.POSTMARK_SERVER_TOKEN);
  const live = profile.launchStatus === 'live';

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
        <>
          <div className="mb-6 grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold">Agent status</h2>
                    <Badge tone={live ? 'green' : 'amber'}>{live ? 'Live' : 'Paused (draft)'}</Badge>
                  </div>
                  <p className="mt-1 text-sm text-muted">
                    {live
                      ? 'The agent is answering customers on every configured channel.'
                      : 'The agent is paused. The widget and email will not answer real customers until you launch — the test chat still works.'}
                  </p>
                </div>
                {isOwner ? <LaunchPauseButton live={live} /> : null}
              </div>
            </Card>
            <Card>
              <h2 className="mb-1 text-sm font-semibold">Channel status</h2>
              <ul className="space-y-1 text-sm">
                <li className="flex justify-between">
                  <span>Widget</span>
                  <Badge tone={channel.publicKey ? 'green' : 'gray'}>
                    {channel.publicKey ? (channel.allowedOrigins.length > 0 ? 'active' : 'waiting for embed') : 'not set up'}
                  </Badge>
                </li>
                <li className="flex justify-between">
                  <span>Email</span>
                  <Badge tone={channel.inboundEmailToken ? 'green' : 'gray'}>
                    {channel.inboundEmailToken ? 'active' : 'not set up'}
                  </Badge>
                </li>
              </ul>
            </Card>
          </div>
          <ChannelForms
            channel={channel}
            canManage={canManage}
            emailConfigured={emailConfigured}
            apiBaseUrl={dashboardEnv().PUBLIC_API_URL ?? null}
          />
        </>
      )}
    </>
  );
}

import {
  countCustomers,
  countDocuments,
  getChannelDashboard,
  getPolicyRules,
  getTenantProfile,
  listPolicies,
} from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { PageHeader } from '../../../components/ui.tsx';
import { OnboardingWizard } from './wizard.tsx';

export const dynamic = 'force-dynamic';

export default async function OnboardingPage() {
  const ctx = await requireSession();
  const [profile, documents, customers, policies, channel] = await Promise.all([
    getTenantProfile(ctx.tenantId),
    countDocuments(ctx.tenantId),
    countCustomers(ctx.tenantId),
    listPolicies(ctx.tenantId),
    getChannelDashboard(ctx.tenantId),
  ]);
  const activePolicy = policies.find(p => p.status === 'active') ?? null;
  const activeRules = activePolicy
    ? await getPolicyRules(ctx.tenantId, activePolicy.id)
    : [];

  return (
    <>
      <PageHeader
        title="Set up your workspace"
        subtitle="Connect your docs, write your policy, and launch. You can leave and come back anytime — progress is saved."
      />
      <OnboardingWizard
        tenantName={profile.name}
        launchStatus={profile.launchStatus}
        documentCount={documents}
        customerCount={customers}
        hasActivePolicy={activePolicy !== null}
        activePolicyVersion={activePolicy?.version ?? null}
        activeRulesJson={JSON.stringify(
          activeRules.map(r => ({
            priority: r.priority,
            conditions: r.conditions,
            outcome: r.outcome,
            retentionOffers: r.retentionOffers,
            sourceLine: r.sourceLine,
          })),
        )}
        channel={{
          configured: channel.configured,
          publicKey: channel.publicKey,
          allowedOrigins: channel.allowedOrigins,
          fromAddress: channel.fromAddress,
          replyToDomain: channel.replyToDomain,
          inboundEmailToken: channel.inboundEmailToken,
        }}
        isOwner={ctx.role === 'owner'}
        canManage={ctx.role === 'admin' || ctx.role === 'owner'}
      />
    </>
  );
}

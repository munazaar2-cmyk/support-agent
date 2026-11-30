import { PolicyFactsSchema } from '@support-agent/core';
import { FakeAccountProvider } from '@support-agent/executors';
import type { AgentTicket } from '@support-agent/db';

export const DEV_SAMPLE_CUSTOMER_REF = 'dev-sample-customer-not-real';

const developmentAccount = PolicyFactsSchema.parse({
  planName: 'monthly',
  amountPaidCents: 5000,
  daysSincePayment: 3,
  usageLevel: 'low',
  priorRefundCount: 0,
  subscriptionStatus: 'active',
  retentionOfferState: 'none',
});

export function createDevelopmentAccountProvider(
  ticket: AgentTicket,
): FakeAccountProvider {
  const isSampleTicket = ticket.tenantName === 'Development tenant' &&
    ticket.customerRef === DEV_SAMPLE_CUSTOMER_REF;
  return new FakeAccountProvider(isSampleTicket
    ? { [DEV_SAMPLE_CUSTOMER_REF]: developmentAccount }
    : {});
}

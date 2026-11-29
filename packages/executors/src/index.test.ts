import { describe, expect, it } from 'vitest';
import { FakeAccountProvider, FakeExecutor } from './index.ts';

const facts = {
  planName: 'monthly',
  amountPaidCents: 5000,
  daysSincePayment: 3,
  usageLevel: 'low' as const,
  priorRefundCount: 0,
  subscriptionStatus: 'active',
  retentionOfferState: 'none' as const,
};

describe('fake account provider', () => {
  it('validates account fixtures and reports missing customers', async () => {
    const accounts = new FakeAccountProvider({ customer: facts });
    await expect(accounts.getAccount('customer')).resolves.toEqual(facts);
    await expect(accounts.getAccount('missing')).rejects.toThrow('Account was not found.');
  });
});

describe('fake executor', () => {
  it('executes an idempotency key once and rejects reuse for another action', async () => {
    const executor = new FakeExecutor();
    const input = {
      tenantId: 'c5b61b60-5f33-40a8-a20a-41922ba88b5d',
      actionId: 'e0f03f79-91c3-484c-8d91-3f2a5af60a3a',
      customerRef: 'customer',
      idempotencyKey: 'refund-request-1',
      params: {},
      amountCents: 1000,
      reason: 'duplicate charge',
    };

    const first = await executor.refund(input);
    const second = await executor.refund(input);

    expect(second).toEqual(first);
    expect(executor.calls).toHaveLength(1);
    await expect(executor.cancel({
      ...input,
      actionId: '16a9a641-8570-49ea-8198-a050c1fbc638',
    })).rejects.toThrow('Idempotency key was reused for a different action.');
    expect(executor.calls).toHaveLength(1);
  });
});

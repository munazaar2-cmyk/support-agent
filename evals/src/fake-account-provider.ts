import { FakeAccountProvider } from '@support-agent/executors';
import type { PolicyFacts } from '@support-agent/core';
import type { CustomerFixture } from './schema.ts';

/**
 * Eval/test-only account provider backed by golden-ticket customer fixtures.
 * Unknown customer references fail closed with AccountNotFoundError, exactly
 * like the production providers.
 */
export class FixtureAccountProvider extends FakeAccountProvider {
  constructor(customers: Iterable<CustomerFixture>) {
    const accounts: Record<string, PolicyFacts> = {};
    for (const customer of customers) {
      accounts[customer.id] = customer.facts;
    }
    super(accounts);
  }
}

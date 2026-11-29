import { z } from 'zod';
import {
  PolicyFactsSchema,
  TenantIdSchema,
  type Action,
  type PolicyFacts,
} from '@support-agent/core';

export const AccountSnapshotSchema = PolicyFactsSchema;
export type AccountSnapshot = PolicyFacts;

export interface AccountProvider {
  getAccount(customerRef: string): Promise<AccountSnapshot>;
}

export class AccountNotFoundError extends Error {
  constructor() {
    super('Account was not found.');
    this.name = 'AccountNotFoundError';
  }
}

export class FakeAccountProvider implements AccountProvider {
  private readonly accounts: Map<string, AccountSnapshot>;

  constructor(accounts: Readonly<Record<string, AccountSnapshot>> = {}) {
    this.accounts = new Map(
      Object.entries(accounts).map(([customerRef, account]) => [
        z.string().min(1).parse(customerRef),
        AccountSnapshotSchema.parse(account),
      ]),
    );
  }

  setAccount(customerRef: string, account: AccountSnapshot): void {
    this.accounts.set(
      z.string().min(1).parse(customerRef),
      AccountSnapshotSchema.parse(account),
    );
  }

  async getAccount(customerRef: string): Promise<AccountSnapshot> {
    const account = this.accounts.get(z.string().min(1).parse(customerRef));
    if (!account) {
      throw new AccountNotFoundError();
    }
    return AccountSnapshotSchema.parse(account);
  }
}

export const ExecutorInputSchema = z.object({
  tenantId: TenantIdSchema,
  actionId: z.string().uuid(),
  customerRef: z.string().min(1),
  idempotencyKey: z.string().min(1),
  params: z.record(z.string(), z.unknown()),
  amountCents: z.number().int().nullable(),
  reason: z.string().min(1),
});
export type ExecutorInput = z.infer<typeof ExecutorInputSchema>;

export const ExecutorOperationSchema = z.enum([
  'resetPassword',
  'changePlan',
  'refund',
  'cancel',
  'pause',
  'applyDiscount',
]);
export type ExecutorOperation = z.infer<typeof ExecutorOperationSchema>;

export const ExecutorResultSchema = z.object({
  actionId: z.string().uuid(),
  operation: ExecutorOperationSchema,
  idempotencyKey: z.string().min(1),
  status: z.literal('completed'),
});
export type ExecutorResult = z.infer<typeof ExecutorResultSchema>;

export interface Executor {
  resetPassword(input: ExecutorInput): Promise<ExecutorResult>;
  changePlan(input: ExecutorInput): Promise<ExecutorResult>;
  refund(input: ExecutorInput): Promise<ExecutorResult>;
  cancel(input: ExecutorInput): Promise<ExecutorResult>;
  pause(input: ExecutorInput): Promise<ExecutorResult>;
  applyDiscount(input: ExecutorInput): Promise<ExecutorResult>;
}

export class FakeExecutor implements Executor {
  readonly calls: ExecutorResult[] = [];
  private readonly results = new Map<string, ExecutorResult>();

  resetPassword(input: ExecutorInput): Promise<ExecutorResult> {
    return this.execute('resetPassword', input);
  }

  changePlan(input: ExecutorInput): Promise<ExecutorResult> {
    return this.execute('changePlan', input);
  }

  refund(input: ExecutorInput): Promise<ExecutorResult> {
    return this.execute('refund', input);
  }

  cancel(input: ExecutorInput): Promise<ExecutorResult> {
    return this.execute('cancel', input);
  }

  pause(input: ExecutorInput): Promise<ExecutorResult> {
    return this.execute('pause', input);
  }

  applyDiscount(input: ExecutorInput): Promise<ExecutorResult> {
    return this.execute('applyDiscount', input);
  }

  private async execute(
    operation: ExecutorOperation,
    rawInput: ExecutorInput,
  ): Promise<ExecutorResult> {
    const input = ExecutorInputSchema.parse(rawInput);
    const key = `${input.tenantId}:${input.idempotencyKey}`;
    const existing = this.results.get(key);
    if (existing) {
      if (existing.actionId !== input.actionId || existing.operation !== operation) {
        throw new Error('Idempotency key was reused for a different action.');
      }
      return existing;
    }

    const result = ExecutorResultSchema.parse({
      actionId: input.actionId,
      operation,
      idempotencyKey: input.idempotencyKey,
      status: 'completed',
    });
    this.results.set(key, result);
    this.calls.push(result);
    return result;
  }
}

export function executorOperationForAction(type: Action['type']): ExecutorOperation {
  switch (type) {
    case 'password_reset':
      return 'resetPassword';
    case 'plan_change':
      return 'changePlan';
    case 'refund':
      return 'refund';
    case 'cancellation':
      return 'cancel';
  }
}

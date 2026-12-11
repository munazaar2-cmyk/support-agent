import type { PoolClient } from 'pg';
import { z } from 'zod';
import { PolicyFactsSchema } from '@support-agent/core';
import { AccountNotFoundError, type AccountProvider } from '@support-agent/executors';
import { withTenant } from './pool.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
// Fail closed: a customer with no recorded payment is treated as far outside
// any refund window rather than as having just paid.
const UNKNOWN_DAYS_SINCE_PAYMENT = 36_500;

export const BillingIntervalSchema = z.enum(['monthly', 'annual']);
export const SubscriptionStatusSchema = z.enum([
  'active',
  'trialing',
  'past_due',
  'paused',
  'cancelled',
]);
export const UsageLevelSchema = z.enum(['none', 'low', 'medium', 'high']);
export const RetentionOfferStateSchema = z.enum([
  'none',
  'offered',
  'declined',
  'accepted',
]);

const emptyToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const requiredInt = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().nonnegative(),
);

const optionalDate = z.preprocess((value: unknown) => {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  return value;
}, z.union([
  z.string().refine(value => !Number.isNaN(Date.parse(value)), {
    message: 'Invalid date.',
  }),
  z.date(),
]).transform(value => new Date(value).toISOString()).nullable());

export const CustomerRecordSchema = z.object({
  customerRef: z.string().min(1).max(200),
  email: z.preprocess(emptyToUndefined, z.string().max(320).nullable().default(null)),
  displayName: z.preprocess(
    emptyToUndefined,
    z.string().max(200).nullable().default(null),
  ),
  planName: z.string().min(1).max(100),
  billingInterval: BillingIntervalSchema.default('monthly'),
  subscriptionStatus: SubscriptionStatusSchema,
  amountPaidCents: requiredInt,
  lastPaymentAt: optionalDate.default(null),
  usageLevel: UsageLevelSchema.default('low'),
  priorRefundCount: requiredInt.default(0),
  retentionOfferState: RetentionOfferStateSchema.default('none'),
  extra: z.record(z.string(), z.unknown()).default({}),
}).strict();

export type CustomerRecord = z.infer<typeof CustomerRecordSchema>;

export const CustomerRowSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  customer_ref: z.string().min(1),
  email: z.string().nullable(),
  display_name: z.string().nullable(),
  plan_name: z.string().min(1),
  billing_interval: BillingIntervalSchema,
  subscription_status: SubscriptionStatusSchema,
  amount_paid_cents: z.number().int().nonnegative(),
  last_payment_at: z.coerce.date().nullable(),
  usage_level: UsageLevelSchema,
  prior_refund_count: z.number().int().nonnegative(),
  retention_offer_state: RetentionOfferStateSchema,
  extra: z.record(z.string(), z.unknown()),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
});

export type CustomerRow = z.infer<typeof CustomerRowSchema>;

export const CUSTOMER_COLUMNS = `id, tenant_id, customer_ref, email, display_name,
  plan_name, billing_interval, subscription_status, amount_paid_cents,
  last_payment_at, usage_level, prior_refund_count, retention_offer_state,
  extra, created_at, updated_at`;

export function rowToRecord(row: CustomerRow): CustomerRecord {
  return CustomerRecordSchema.parse({
    customerRef: row.customer_ref,
    email: row.email,
    displayName: row.display_name,
    planName: row.plan_name,
    billingInterval: row.billing_interval,
    subscriptionStatus: row.subscription_status,
    amountPaidCents: row.amount_paid_cents,
    lastPaymentAt: row.last_payment_at?.toISOString() ?? null,
    usageLevel: row.usage_level,
    priorRefundCount: row.prior_refund_count,
    retentionOfferState: row.retention_offer_state,
    extra: row.extra,
  });
}

export function daysSincePayment(lastPaymentAt: string | null, now: Date): number {
  if (lastPaymentAt === null) {
    return UNKNOWN_DAYS_SINCE_PAYMENT;
  }
  const elapsed = now.getTime() - new Date(lastPaymentAt).getTime();
  if (elapsed <= 0) {
    return 0;
  }
  return Math.ceil(elapsed / DAY_MS);
}

export const DbAccountSnapshotSchema = PolicyFactsSchema.extend({
  displayName: z.string().max(200).nullable(),
});
export type DbAccountSnapshot = z.infer<typeof DbAccountSnapshotSchema>;

export function projectAccount(row: CustomerRow, now: Date): DbAccountSnapshot {
  const record = rowToRecord(row);
  return DbAccountSnapshotSchema.parse({
    planName: record.planName,
    amountPaidCents: record.amountPaidCents,
    daysSincePayment: daysSincePayment(record.lastPaymentAt, now),
    usageLevel: record.usageLevel,
    priorRefundCount: record.priorRefundCount,
    subscriptionStatus: record.subscriptionStatus,
    retentionOfferState: record.retentionOfferState,
    displayName: record.displayName,
  });
}

export interface DbAccountProviderOptions {
  tenantId: string;
  now?: () => Date;
  withTenantFn?: typeof withTenant;
}

export class DbAccountProvider implements AccountProvider {
  private readonly tenantId: string;
  private readonly now: () => Date;
  private readonly withTenantFn: typeof withTenant;

  constructor(options: DbAccountProviderOptions) {
    this.tenantId = options.tenantId;
    this.now = options.now ?? (() => new Date());
    this.withTenantFn = options.withTenantFn ?? withTenant;
  }

  async getAccount(customerRef: string): Promise<DbAccountSnapshot> {
    const ref = z.string().min(1).max(500).parse(customerRef);
    return this.withTenantFn(this.tenantId, async (client: PoolClient) => {
      const result = await client.query(
        `SELECT ${CUSTOMER_COLUMNS} FROM app.customers
         WHERE tenant_id = $1 AND customer_ref = $2`,
        [this.tenantId, ref],
      );
      const rawRow = result.rows[0];
      if (!rawRow) {
        throw new AccountNotFoundError();
      }
      return projectAccount(CustomerRowSchema.parse(rawRow), this.now());
    });
  }
}

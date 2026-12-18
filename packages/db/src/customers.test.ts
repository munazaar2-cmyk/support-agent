import { describe, expect, it } from 'vitest';
import { daysSincePayment, projectAccount, rowToRecord } from './customers.ts';
import type { CustomerRow } from './customers.ts';
import {
  parseCsv,
  parseCustomerCsv,
  parseCustomerFile,
  parseCustomerJson,
  planCustomerImport,
  suggestColumnMapping,
} from './customers-import.ts';

const HEADER =
  'customer_ref,email,display_name,plan_name,billing_interval,subscription_status,' +
  'amount_paid_cents,last_payment_at,usage_level,prior_refund_count,retention_offer_state';

function csvRow(ref: string, overrides: Record<string, string> = {}): string {
  const cells: Record<string, string> = {
    customer_ref: ref,
    email: `${ref}@example.com`,
    display_name: `Name ${ref}`,
    plan_name: 'team',
    billing_interval: 'monthly',
    subscription_status: 'active',
    amount_paid_cents: '4900',
    last_payment_at: '2025-01-15T10:00:00Z',
    usage_level: 'low',
    prior_refund_count: '0',
    retention_offer_state: 'none',
    ...overrides,
  };
  return HEADER.split(',').map(column => cells[column] ?? '').join(',');
}

describe('parseCsv', () => {
  it('parses quotes, escaped quotes, commas and newlines', () => {
    const table = parseCsv('a,b\n"x, y","say ""hi""\nnext"\nplain,2\n');
    expect(table).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"\nnext'],
      ['plain', '2'],
    ]);
  });

  it('handles CRLF and a BOM', () => {
    expect(parseCsv('﻿a,b\r\n1,2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
  });
});

describe('parseCustomerCsv', () => {
  it('parses a valid file', () => {
    const parsed = parseCustomerCsv(`${HEADER}\n${csvRow('c-1')}\n${csvRow('c-2', { billing_interval: 'annual' })}\n`);
    expect(parsed.issues).toEqual([]);
    expect(parsed.duplicates).toEqual([]);
    expect(parsed.records).toHaveLength(2);
    expect(parsed.records[0]).toMatchObject({
      customerRef: 'c-1',
      planName: 'team',
      billingInterval: 'monthly',
      subscriptionStatus: 'active',
      amountPaidCents: 4900,
      usageLevel: 'low',
      priorRefundCount: 0,
      retentionOfferState: 'none',
      extra: {},
    });
    expect(parsed.records[1]?.billingInterval).toBe('annual');
  });

  it('reports invalid rows with row numbers and field names, not values', () => {
    const parsed = parseCustomerCsv(
      `${HEADER}\n${csvRow('c-ok')}\n${csvRow('c-bad', { subscription_status: 'weird', amount_paid_cents: 'abc' })}\n`,
    );
    expect(parsed.records).toHaveLength(1);
    expect(parsed.issues).toEqual([{ row: 3, fields: expect.arrayContaining(['subscriptionStatus', 'amountPaidCents']) }]);
    expect(JSON.stringify(parsed.issues)).not.toContain('weird');
    expect(JSON.stringify(parsed.issues)).not.toContain('abc');
  });

  it('rejects unknown columns unless named via extra-columns', () => {
    const withExtra = `${HEADER},loyalty_tier\n${csvRow('c-1')},gold\n`;
    const rejected = parseCustomerCsv(withExtra);
    expect(rejected.records).toHaveLength(0);
    expect(rejected.issues[0]?.fields).toContain('loyalty_tier');
    const accepted = parseCustomerCsv(withExtra, ['loyalty_tier']);
    expect(accepted.records[0]?.extra).toEqual({ loyalty_tier: 'gold' });
  });

  it('reports duplicate customer_ref values', () => {
    const parsed = parseCustomerCsv(`${HEADER}\n${csvRow('c-1')}\n${csvRow('c-1')}\n`);
    expect(parsed.duplicates).toEqual(['c-1']);
  });

  it('requires the mandatory columns', () => {
    const parsed = parseCustomerCsv('customer_ref,plan_name\nc-1,team\n');
    expect(parsed.records).toHaveLength(0);
    expect(parsed.issues[0]?.fields).toEqual(
      expect.arrayContaining(['subscription_status', 'amount_paid_cents']),
    );
  });
});

describe('parseCustomerJson', () => {
  it('parses an array of objects with snake_case keys', () => {
    const parsed = parseCustomerJson(JSON.stringify([{
      customer_ref: 'c-1',
      plan_name: 'solo',
      subscription_status: 'trialing',
      amount_paid_cents: 0,
      extra: { region: 'eu' },
    }]));
    expect(parsed.issues).toEqual([]);
    expect(parsed.records[0]).toMatchObject({
      customerRef: 'c-1',
      planName: 'solo',
      subscriptionStatus: 'trialing',
      amountPaidCents: 0,
      extra: { region: 'eu' },
    });
  });

  it('rejects non-array JSON and non-object rows', () => {
    expect(parseCustomerJson('{"a":1}').issues[0]?.fields).toEqual(['json']);
    expect(parseCustomerJson('[1]').issues[0]?.fields).toEqual(['record']);
    expect(parseCustomerJson('not json').issues[0]?.fields).toEqual(['json']);
  });
});

describe('parseCustomerFile', () => {
  it('dispatches on the file extension', () => {
    expect(parseCustomerFile('customers.json', '[]').issues).toEqual([]);
    expect(parseCustomerFile('customers.csv', `${HEADER}\n`).issues).toEqual([]);
  });
});

describe('column mapping', () => {
  const ALIAS_HEADER = 'id,Email,Plan,Status,Paid,Notes';
  const ALIAS_ROW = 'c-9,casey@example.com,pro,active,9900,ignore me';

  it('suggests canonical fields for common aliases', () => {
    const suggested = suggestColumnMapping(ALIAS_HEADER.split(','));
    expect(suggested).toMatchObject({
      id: 'customer_ref',
      Email: 'email',
      Plan: 'plan_name',
      Status: 'subscription_status',
      Paid: 'amount_paid_cents',
    });
    expect(suggested.Notes).toBeUndefined();
  });

  it('imports rows through an explicit column mapping', () => {
    const mapping = suggestColumnMapping(ALIAS_HEADER.split(','));
    mapping.Notes = '-';
    const parsed = parseCustomerCsv(
      `${ALIAS_HEADER}\n${ALIAS_ROW}\n`,
      [],
      mapping,
    );
    expect(parsed.issues).toEqual([]);
    expect(parsed.records).toHaveLength(1);
    expect(parsed.records[0]).toMatchObject({
      customerRef: 'c-9',
      email: 'casey@example.com',
      planName: 'pro',
      subscriptionStatus: 'active',
      amountPaidCents: 9900,
    });
  });

  it('reports required columns that no source column maps to', () => {
    const parsed = parseCustomerCsv(
      'id,Plan\nc-9,pro\n',
      [],
      { id: 'customer_ref', Plan: 'plan_name' },
    );
    expect(parsed.records).toHaveLength(0);
    expect(parsed.issues[0]?.fields).toEqual(
      expect.arrayContaining(['subscription_status', 'amount_paid_cents']),
    );
  });
});

describe('daysSincePayment', () => {
  const now = new Date('2025-06-01T00:00:00Z');
  const daysAgo = (days: number, extraMs = 0) =>
    new Date(now.getTime() - days * 86_400_000 - extraMs).toISOString();

  it('returns exact day counts', () => {
    expect(daysSincePayment(daysAgo(14), now)).toBe(14);
    expect(daysSincePayment(daysAgo(0), now)).toBe(0);
  });

  it('counts 14 days + 1 second as 15', () => {
    expect(daysSincePayment(daysAgo(14, 1000), now)).toBe(15);
  });

  it('treats a future payment as 0 and a missing payment as fail-closed', () => {
    expect(daysSincePayment(daysAgo(-2), now)).toBe(0);
    expect(daysSincePayment(null, now)).toBe(36_500);
  });
});

describe('projectAccount', () => {
  const baseRow: CustomerRow = {
    id: 'c5b61b60-5f33-40a8-a20a-41922ba88b5d',
    tenant_id: 'e0f03f79-91c3-484c-8d91-3f2a5af60a3a',
    customer_ref: 'c-1',
    email: 'c-1@example.com',
    display_name: 'Casey',
    plan_name: 'team',
    billing_interval: 'monthly',
    subscription_status: 'active',
    amount_paid_cents: 4900,
    last_payment_at: new Date('2025-05-20T00:00:00Z'),
    usage_level: 'low',
    prior_refund_count: 1,
    retention_offer_state: 'offered',
    extra: { internal_note: 'vip' },
    created_at: new Date('2025-01-01T00:00:00Z'),
    updated_at: new Date('2025-01-01T00:00:00Z'),
  };

  it('projects allow-listed facts plus displayName and drops email/extra', () => {
    const snapshot = projectAccount(baseRow, new Date('2025-06-01T00:00:00Z'));
    expect(snapshot).toEqual({
      planName: 'team',
      amountPaidCents: 4900,
      daysSincePayment: 12,
      usageLevel: 'low',
      priorRefundCount: 1,
      subscriptionStatus: 'active',
      retentionOfferState: 'offered',
      displayName: 'Casey',
    });
    expect(snapshot).not.toHaveProperty('email');
    expect(snapshot).not.toHaveProperty('extra');
    expect(snapshot).not.toHaveProperty('customerRef');
  });

  it('rowToRecord round-trips a row', () => {
    const record = rowToRecord(baseRow);
    expect(record.customerRef).toBe('c-1');
    expect(record.lastPaymentAt).toBe('2025-05-20T00:00:00.000Z');
    expect(record.extra).toEqual({ internal_note: 'vip' });
  });
});

describe('planCustomerImport', () => {
  it('classifies inserts, updates and unchanged rows', () => {
    const existing = new Map([
      ['same', {
        customerRef: 'same', email: 's@x.com', displayName: null, planName: 'team',
        billingInterval: 'monthly' as const, subscriptionStatus: 'active' as const,
        amountPaidCents: 100, lastPaymentAt: null, usageLevel: 'low' as const,
        priorRefundCount: 0, retentionOfferState: 'none' as const, extra: {},
      }],
      ['changed', {
        customerRef: 'changed', email: null, displayName: null, planName: 'solo',
        billingInterval: 'monthly' as const, subscriptionStatus: 'active' as const,
        amountPaidCents: 100, lastPaymentAt: null, usageLevel: 'low' as const,
        priorRefundCount: 0, retentionOfferState: 'none' as const, extra: {},
      }],
    ]);
    const records = [
      { ...existing.get('same')! },
      { ...existing.get('changed')!, planName: 'team' },
      {
        customerRef: 'new', email: null, displayName: null, planName: 'team',
        billingInterval: 'monthly' as const, subscriptionStatus: 'active' as const,
        amountPaidCents: 0, lastPaymentAt: null, usageLevel: 'low' as const,
        priorRefundCount: 0, retentionOfferState: 'none' as const, extra: {},
      },
    ];
    const plan = planCustomerImport(existing, records);
    expect(plan.unchanged).toBe(1);
    expect(plan.toUpdate.map(r => r.customerRef)).toEqual(['changed']);
    expect(plan.toInsert.map(r => r.customerRef)).toEqual(['new']);
  });
});

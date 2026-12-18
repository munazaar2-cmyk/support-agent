import { isDeepStrictEqual } from 'node:util';
import type { PoolClient } from 'pg';
import { withTenant } from './pool.ts';
import {
  CUSTOMER_COLUMNS as CUSTOMER_COLUMNS_FOR_IMPORT,
  CustomerRecordSchema,
  CustomerRowSchema,
  rowToRecord,
  type CustomerRecord,
} from './customers.ts';

export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 50_000;
export const IMPORT_BATCH_SIZE = 500;

export interface ImportIssue {
  row: number;
  fields: string[];
}

export interface ParsedImport {
  records: CustomerRecord[];
  issues: ImportIssue[];
  duplicates: string[];
}

const COLUMN_TO_FIELD: Readonly<Record<string, string>> = {
  customer_ref: 'customerRef',
  email: 'email',
  display_name: 'displayName',
  plan_name: 'planName',
  billing_interval: 'billingInterval',
  subscription_status: 'subscriptionStatus',
  amount_paid_cents: 'amountPaidCents',
  last_payment_at: 'lastPaymentAt',
  usage_level: 'usageLevel',
  prior_refund_count: 'priorRefundCount',
  retention_offer_state: 'retentionOfferState',
};

const KNOWN_COLUMNS = new Set(Object.keys(COLUMN_TO_FIELD));

export const CUSTOMER_IMPORT_FIELDS = Object.keys(COLUMN_TO_FIELD);

const REQUIRED_COLUMNS = ['customer_ref', 'plan_name', 'subscription_status', 'amount_paid_cents'];

/**
 * Suggests canonical column names for a CSV header. Exact matches win; a few
 * common aliases cover exports from other tools.
 */
export function suggestColumnMapping(header: readonly string[]): Record<string, string> {
  const normalizedKnown = new Map(
    Object.keys(COLUMN_TO_FIELD).map(column => [
      column.replace(/[^a-z0-9]+/g, ''),
      column,
    ]),
  );
  const aliases: Record<string, string> = {
    id: 'customer_ref',
    customer: 'customer_ref',
    customerid: 'customer_ref',
    userid: 'customer_ref',
    name: 'display_name',
    customername: 'display_name',
    plan: 'plan_name',
    tier: 'plan_name',
    status: 'subscription_status',
    subscription: 'subscription_status',
    paid: 'amount_paid_cents',
    amountpaid: 'amount_paid_cents',
    amountpaidcents: 'amount_paid_cents',
    totalpaid: 'amount_paid_cents',
    payments: 'amount_paid_cents',
    lastpayment: 'last_payment_at',
    paymentdate: 'last_payment_at',
    usage: 'usage_level',
    refunds: 'prior_refund_count',
    refundcount: 'prior_refund_count',
    interval: 'billing_interval',
    billing: 'billing_interval',
    offer: 'retention_offer_state',
    retention: 'retention_offer_state',
  };
  const mapping: Record<string, string> = {};
  for (const column of header) {
    const trimmed = column.trim();
    const normalized = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const known = normalizedKnown.get(normalized);
    if (known !== undefined) {
      mapping[column] = known;
    } else if (aliases[normalized] !== undefined) {
      mapping[column] = aliases[normalized] as string;
    }
  }
  return mapping;
}

export function csvHeaderColumns(text: string): string[] {
  const table = parseCsv(text);
  return table[0] ?? [];
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  let fieldStarted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let index = 0; index < src.length; index += 1) {
    const char = src[index] as string;
    if (inQuotes) {
      if (char === '"') {
        if (src[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
      fieldStarted = false;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && src[index + 1] === '\n') {
        index += 1;
      }
      row.push(field);
      field = '';
      fieldStarted = false;
      if (row.some(cell => cell.trim() !== '')) {
        rows.push(row);
      }
      row = [];
    } else {
      field += char;
      fieldStarted = true;
    }
  }
  row.push(field);
  if (row.some(cell => cell.trim() !== '')) {
    rows.push(row);
  }
  return rows;
}

function validateRecord(
  raw: Record<string, unknown>,
  extraColumns: ReadonlySet<string>,
): { record?: CustomerRecord; fields: string[] } {
  const mapped: Record<string, unknown> = {};
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const field = COLUMN_TO_FIELD[key];
    if (field !== undefined) {
      mapped[field] = value;
    } else if (key === 'extra' && typeof value === 'object' && value !== null) {
      mapped.extra = value;
    } else if (extraColumns.has(key)) {
      extra[key] = typeof value === 'string' ? value.trim() : value;
    }
  }
  if (Object.keys(extra).length > 0) {
    const base = typeof mapped.extra === 'object' && mapped.extra !== null
      ? mapped.extra as Record<string, unknown>
      : {};
    mapped.extra = { ...base, ...extra };
  }
  const fields = new Set<string>();
  if (JSON.stringify(mapped.extra ?? {}).length > 8192) {
    fields.add('extra');
  }
  const parsed = CustomerRecordSchema.safeParse(mapped);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const name = issue.path[0];
      fields.add(typeof name === 'string' ? name : 'record');
    }
    return { fields: [...fields] };
  }
  return { record: parsed.data, fields: [] };
}

function collectDuplicates(records: readonly CustomerRecord[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const record of records) {
    if (seen.has(record.customerRef)) {
      duplicates.add(record.customerRef);
    }
    seen.add(record.customerRef);
  }
  return [...duplicates];
}

export function parseCustomerCsv(
  text: string,
  extraColumns: readonly string[] = [],
  columnAliases: Readonly<Record<string, string>> = {},
): ParsedImport {
  const extraSet = new Set(extraColumns);
  const table = parseCsv(text);
  const header = table[0];
  if (!header) {
    return { records: [], issues: [{ row: 1, fields: ['header'] }], duplicates: [] };
  }
  // Map each source header to its canonical column name. The alias '-' drops
  // the column entirely; unmapped columns keep their own name.
  const canonical = header.map(column => {
    const alias = columnAliases[column];
    if (alias === '-') return null;
    if (alias !== undefined && KNOWN_COLUMNS.has(alias)) return alias;
    return column;
  });
  const allowed = new Set([...KNOWN_COLUMNS, ...extraSet]);
  const unknown = canonical.filter(
    (column): column is string => column !== null && !allowed.has(column),
  );
  if (unknown.length > 0) {
    return {
      records: [],
      issues: [{ row: 1, fields: unknown }],
      duplicates: [],
    };
  }
  const missing = REQUIRED_COLUMNS.filter(
    column => !canonical.includes(column),
  );
  if (missing.length > 0) {
    return { records: [], issues: [{ row: 1, fields: missing }], duplicates: [] };
  }
  const records: CustomerRecord[] = [];
  const issues: ImportIssue[] = [];
  for (let index = 1; index < table.length; index += 1) {
    const cells = table[index] as string[];
    const raw: Record<string, unknown> = {};
    canonical.forEach((column, columnIndex) => {
      if (column !== null) raw[column] = cells[columnIndex] ?? '';
    });
    const result = validateRecord(raw, extraSet);
    if (result.record) {
      records.push(result.record);
    } else {
      issues.push({ row: index + 1, fields: result.fields });
    }
  }
  if (records.length > MAX_IMPORT_ROWS) {
    return {
      records: [],
      issues: [{ row: 0, fields: [`row limit ${MAX_IMPORT_ROWS} exceeded`] }],
      duplicates: [],
    };
  }
  return { records, issues, duplicates: collectDuplicates(records) };
}

export function parseCustomerJson(
  text: string,
  extraColumns: readonly string[] = [],
): ParsedImport {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { records: [], issues: [{ row: 1, fields: ['json'] }], duplicates: [] };
  }
  if (!Array.isArray(raw)) {
    return { records: [], issues: [{ row: 1, fields: ['json'] }], duplicates: [] };
  }
  if (raw.length > MAX_IMPORT_ROWS) {
    return {
      records: [],
      issues: [{ row: 0, fields: [`row limit ${MAX_IMPORT_ROWS} exceeded`] }],
      duplicates: [],
    };
  }
  const extraSet = new Set(extraColumns);
  const records: CustomerRecord[] = [];
  const issues: ImportIssue[] = [];
  raw.forEach((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      issues.push({ row: index + 1, fields: ['record'] });
      return;
    }
    const result = validateRecord(entry as Record<string, unknown>, extraSet);
    if (result.record) {
      records.push(result.record);
    } else {
      issues.push({ row: index + 1, fields: result.fields });
    }
  });
  return { records, issues, duplicates: collectDuplicates(records) };
}

export function parseCustomerFile(
  fileName: string,
  content: string,
  extraColumns: readonly string[] = [],
  columnAliases: Readonly<Record<string, string>> = {},
): ParsedImport {
  if (/\.json$/i.test(fileName)) {
    return parseCustomerJson(content, extraColumns);
  }
  return parseCustomerCsv(content, extraColumns, columnAliases);
}

export interface ImportPlan {
  toInsert: CustomerRecord[];
  toUpdate: CustomerRecord[];
  unchanged: number;
}

export function planCustomerImport(
  existing: ReadonlyMap<string, CustomerRecord>,
  records: readonly CustomerRecord[],
): ImportPlan {
  const plan: ImportPlan = { toInsert: [], toUpdate: [], unchanged: 0 };
  for (const record of records) {
    const current = existing.get(record.customerRef);
    if (!current) {
      plan.toInsert.push(record);
      continue;
    }
    const same =
      current.email === record.email &&
      current.displayName === record.displayName &&
      current.planName === record.planName &&
      current.billingInterval === record.billingInterval &&
      current.subscriptionStatus === record.subscriptionStatus &&
      current.amountPaidCents === record.amountPaidCents &&
      current.lastPaymentAt === record.lastPaymentAt &&
      current.usageLevel === record.usageLevel &&
      current.priorRefundCount === record.priorRefundCount &&
      current.retentionOfferState === record.retentionOfferState &&
      isDeepStrictEqual(current.extra, record.extra);
    if (same) {
      plan.unchanged += 1;
    } else {
      plan.toUpdate.push(record);
    }
  }
  return plan;
}

async function loadExistingCustomers(
  client: PoolClient,
  tenantId: string,
): Promise<Map<string, CustomerRecord>> {
  const result = await client.query(
    `SELECT ${CUSTOMER_COLUMNS_FOR_IMPORT} FROM app.customers WHERE tenant_id = $1`,
    [tenantId],
  );
  const map = new Map<string, CustomerRecord>();
  for (const raw of result.rows) {
    const row = CustomerRowSchema.parse(raw);
    map.set(row.customer_ref, rowToRecord(row));
  }
  return map;
}

const INSERT_SQL = `INSERT INTO app.customers
  (tenant_id, customer_ref, email, display_name, plan_name, billing_interval,
   subscription_status, amount_paid_cents, last_payment_at, usage_level,
   prior_refund_count, retention_offer_state, extra)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)`;

const UPDATE_SQL = `UPDATE app.customers SET
  email = $3, display_name = $4, plan_name = $5, billing_interval = $6,
  subscription_status = $7, amount_paid_cents = $8, last_payment_at = $9,
  usage_level = $10, prior_refund_count = $11, retention_offer_state = $12,
  extra = $13::jsonb
  WHERE tenant_id = $1 AND customer_ref = $2`;

function recordParams(tenantId: string, record: CustomerRecord): unknown[] {
  return [
    tenantId,
    record.customerRef,
    record.email,
    record.displayName,
    record.planName,
    record.billingInterval,
    record.subscriptionStatus,
    record.amountPaidCents,
    record.lastPaymentAt,
    record.usageLevel,
    record.priorRefundCount,
    record.retentionOfferState,
    JSON.stringify(record.extra),
  ];
}

async function applyChunk(
  client: PoolClient,
  tenantId: string,
  records: readonly CustomerRecord[],
): Promise<{ inserted: number; updated: number; unchanged: number }> {
  const existing = await loadExistingCustomers(client, tenantId);
  const plan = planCustomerImport(existing, records);
  for (const record of plan.toInsert) {
    await client.query(INSERT_SQL, recordParams(tenantId, record));
  }
  for (const record of plan.toUpdate) {
    await client.query(UPDATE_SQL, recordParams(tenantId, record));
  }
  return {
    inserted: plan.toInsert.length,
    updated: plan.toUpdate.length,
    unchanged: plan.unchanged,
  };
}

export interface ImportCounts {
  inserted: number;
  updated: number;
  unchanged: number;
}

export async function previewCustomerImport(
  tenantId: string,
  records: readonly CustomerRecord[],
  tenantTransaction: typeof withTenant = withTenant,
): Promise<ImportPlan> {
  return tenantTransaction(tenantId, async client => {
    const existing = await loadExistingCustomers(client, tenantId);
    return planCustomerImport(existing, records);
  });
}

export async function applyCustomerImport(
  tenantId: string,
  records: readonly CustomerRecord[],
  tenantTransaction: typeof withTenant = withTenant,
): Promise<ImportCounts> {
  const totals: ImportCounts = { inserted: 0, updated: 0, unchanged: 0 };
  for (let index = 0; index < records.length; index += IMPORT_BATCH_SIZE) {
    const chunk = records.slice(index, index + IMPORT_BATCH_SIZE);
    const counts = await tenantTransaction(tenantId, client =>
      applyChunk(client, tenantId, chunk),
    );
    totals.inserted += counts.inserted;
    totals.updated += counts.updated;
    totals.unchanged += counts.unchanged;
  }
  return totals;
}

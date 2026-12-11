import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { TenantIdSchema, type ToolRisk } from '@support-agent/core';
import { withSystemClient, withTenant } from './pool.ts';

export const ApiKeyKindSchema = z.enum(['read', 'write', 'approver']);
export type ApiKeyKind = z.infer<typeof ApiKeyKindSchema>;

export const ApiKeyScopeSchema = z.enum(['customers.write']);
export type ApiKeyScope = z.infer<typeof ApiKeyScopeSchema>;

const KEY_PATTERN = /^sa_live_([a-z2-7]{8})_([A-Za-z0-9_-]{43})$/;
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const DUMMY_HASH = createHash('sha256').update('sa_live_dummy_dummy').digest();

export interface GeneratedApiKey {
  key: string;
  prefix: string;
  hash: Buffer;
}

export function generateApiKey(): GeneratedApiKey {
  let prefix = '';
  for (let index = 0; index < 8; index += 1) {
    prefix += BASE32_ALPHABET[(randomBytes(1)[0] ?? 0) % 32];
  }
  const secret = randomBytes(32).toString('base64url');
  const key = `sa_live_${prefix}_${secret}`;
  return { key, prefix, hash: hashApiKey(key) };
}

export function hashApiKey(key: string): Buffer {
  return createHash('sha256').update(key).digest();
}

const ApiKeyRowSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  key_hash: z.string().regex(/^[0-9a-f]{64}$/),
  kind: ApiKeyKindSchema,
  allowed_tools: z.array(z.string().min(1)).min(1).max(20),
  scopes: z.array(ApiKeyScopeSchema),
  revoked_at: z.coerce.date().nullable(),
  expires_at: z.coerce.date().nullable(),
});
type ApiKeyRow = z.infer<typeof ApiKeyRowSchema>;

export interface ApiKeyAuth {
  keyId: string;
  tenantId: string;
  kind: ApiKeyKind;
  allowedTools: string[];
  scopes: ApiKeyScope[];
  prefix: string;
}

export interface CreateApiKeyOptions {
  tenantId: string;
  name: string;
  kind: ApiKeyKind;
  allowedTools: readonly string[];
  scopes?: readonly ApiKeyScope[];
  createdVia: 'cli' | 'dashboard';
  createdBy?: string | null;
  approverConfirmedByHuman?: boolean;
  expiresAt?: Date | null;
  availableTools?: readonly { name: string; risk: ToolRisk }[];
  tenantTransaction?: typeof withTenant;
  systemClient?: typeof withSystemClient;
}

export interface CreatedApiKey {
  id: string;
  prefix: string;
  key: string;
}

export function validateApiKeyTools(
  kind: ApiKeyKind,
  allowedTools: readonly string[],
  availableTools: readonly { name: string; risk: ToolRisk }[],
): void {
  const known = new Map(availableTools.map(tool => [tool.name, tool.risk]));
  const unknown = allowedTools.filter(name => !known.has(name));
  if (unknown.length > 0) {
    throw new Error(`Unknown tools: ${unknown.join(', ')}`);
  }
  if (allowedTools.includes('approve_action') && kind !== 'approver') {
    throw new Error('approve_action requires an approver key.');
  }
  if (kind === 'approver' && !allowedTools.includes('approve_action')) {
    throw new Error('Approver keys must include approve_action.');
  }
  if (kind === 'read') {
    const writeTools = allowedTools.filter(name => known.get(name) === 'write');
    if (writeTools.length > 0) {
      throw new Error(`Read keys cannot include write tools: ${writeTools.join(', ')}`);
    }
  }
  if (kind === 'write' && allowedTools.includes('approve_action')) {
    throw new Error('Write keys cannot include approve_action.');
  }
}

export async function createApiKey(
  options: CreateApiKeyOptions,
): Promise<CreatedApiKey> {
  if (options.kind === 'approver' && options.createdVia === 'cli' &&
      options.approverConfirmedByHuman !== true) {
    throw new Error('Approver keys require explicit human confirmation (--i-am-a-human).');
  }
  if (options.availableTools) {
    validateApiKeyTools(options.kind, options.allowedTools, options.availableTools);
  }
  const tenantId = TenantIdSchema.parse(options.tenantId);
  const name = z.string().min(1).max(100).parse(options.name);
  const tools = z.array(z.string().min(1)).min(1).max(20).parse([...options.allowedTools]);
  const scopes = z.array(ApiKeyScopeSchema).parse([...(options.scopes ?? [])]);
  const generated = generateApiKey();
  const transaction = options.tenantTransaction ?? withTenant;
  const id = await transaction(tenantId, async client => {
    const result = await client.query<{ id: string }>(
      `INSERT INTO app.api_keys
         (tenant_id, name, key_prefix, key_hash, kind, allowed_tools, scopes,
          created_by, created_via, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        tenantId,
        name,
        generated.prefix,
        `\\x${generated.hash.toString('hex')}`,
        options.kind,
        tools,
        scopes,
        options.createdBy ?? null,
        options.createdVia,
        options.expiresAt ?? null,
      ],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('API key insert returned no row.');
    }
    return z.string().uuid().parse(row.id);
  });
  return { id, prefix: generated.prefix, key: generated.key };
}

export interface ApiKeySummary {
  id: string;
  name: string;
  prefix: string;
  kind: ApiKeyKind;
  allowedTools: string[];
  scopes: ApiKeyScope[];
  createdVia: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date | null;
}

const ApiKeySummaryRowSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  key_prefix: z.string(),
  kind: ApiKeyKindSchema,
  allowed_tools: z.array(z.string()),
  scopes: z.array(ApiKeyScopeSchema),
  created_via: z.string(),
  created_at: z.coerce.date(),
  last_used_at: z.coerce.date().nullable(),
  revoked_at: z.coerce.date().nullable(),
  expires_at: z.coerce.date().nullable(),
});

export async function listApiKeys(
  tenantId: string,
  tenantTransaction: typeof withTenant = withTenant,
): Promise<ApiKeySummary[]> {
  const validated = TenantIdSchema.parse(tenantId);
  return tenantTransaction(validated, async client => {
    const result = await client.query(
      `SELECT id, name, key_prefix, kind, allowed_tools, scopes, created_via,
              created_at, last_used_at, revoked_at, expires_at
       FROM app.api_keys WHERE tenant_id = $1 ORDER BY created_at DESC`,
      [validated],
    );
    return result.rows.map(row => {
      const parsed = ApiKeySummaryRowSchema.parse(row);
      return {
        id: parsed.id,
        name: parsed.name,
        prefix: parsed.key_prefix,
        kind: parsed.kind,
        allowedTools: parsed.allowed_tools,
        scopes: parsed.scopes,
        createdVia: parsed.created_via,
        createdAt: parsed.created_at,
        lastUsedAt: parsed.last_used_at,
        revokedAt: parsed.revoked_at,
        expiresAt: parsed.expires_at,
      };
    });
  });
}

export async function revokeApiKey(
  tenantId: string,
  prefix: string,
  tenantTransaction: typeof withTenant = withTenant,
): Promise<boolean> {
  const validated = TenantIdSchema.parse(tenantId);
  const validPrefix = z.string().regex(/^[a-z2-7]{8}$/).parse(prefix);
  return tenantTransaction(validated, async client => {
    const result = await client.query(
      `UPDATE app.api_keys SET revoked_at = now()
       WHERE tenant_id = $1 AND key_prefix = $2 AND revoked_at IS NULL`,
      [validated, validPrefix],
    );
    return (result.rowCount ?? 0) > 0;
  });
}

async function lookupKeyRow(
  prefix: string,
  systemClient: typeof withSystemClient,
): Promise<ApiKeyRow | null> {
  return systemClient(async client => {
    const result = await client.query(
      `SELECT id, tenant_id, encode(key_hash, 'hex') AS key_hash, kind,
              allowed_tools, scopes, revoked_at, expires_at
       FROM app.resolve_api_key($1)`,
      [prefix],
    );
    const raw = result.rows[0];
    return raw ? ApiKeyRowSchema.parse(raw) : null;
  });
}

export async function authenticateApiKey(
  rawKey: unknown,
  options: {
    systemClient?: typeof withSystemClient;
    tenantTransaction?: typeof withTenant;
    now?: () => Date;
  } = {},
): Promise<ApiKeyAuth | null> {
  const systemClient = options.systemClient ?? withSystemClient;
  const tenantTransaction = options.tenantTransaction ?? withTenant;
  const now = options.now ?? (() => new Date());
  const key = typeof rawKey === 'string' ? rawKey : '';
  const match = KEY_PATTERN.exec(key);
  const providedHash = hashApiKey(key || 'sa_live_invalid');
  const prefix = match?.[1];
  const row = prefix ? await lookupKeyRow(prefix, systemClient) : null;

  const storedHash = row ? Buffer.from(row.key_hash, 'hex') : DUMMY_HASH;
  const hashesMatch = timingSafeEqual(providedHash, storedHash);
  if (!row || !hashesMatch || row.revoked_at !== null) {
    return null;
  }
  if (row.expires_at !== null && row.expires_at.getTime() <= now().getTime()) {
    return null;
  }

  const tenantId = TenantIdSchema.parse(row.tenant_id);
  await tenantTransaction(tenantId, async client => {
    await client.query(
      `UPDATE app.api_keys SET last_used_at = $3
       WHERE id = $1 AND tenant_id = $2
         AND (last_used_at IS NULL OR last_used_at < $3::timestamptz - interval '1 minute')`,
      [row.id, tenantId, now()],
    );
  });

  return {
    keyId: row.id,
    tenantId,
    kind: row.kind,
    allowedTools: row.allowed_tools,
    scopes: row.scopes,
    prefix: match?.[1] ?? '',
  };
}

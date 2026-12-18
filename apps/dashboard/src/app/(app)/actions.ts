'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  ActionTypeSchema,
  evaluatePolicy,
  PolicyFactsSchema,
  PolicyRuleSchema,
  verifyProposal,
  TicketTagSchema,
  type Permission,
} from '@support-agent/core';
import { FakeAccountProvider, FakeExecutor } from '@support-agent/executors';
import {
  activatePolicy,
  addMember,
  ApiKeyScopeSchema,
  applyCustomerImport,
  approveActionManual,
  approveReply,
  createApiKey,
  createDraftPolicy,
  createSupportToolRegistry,
  csvHeaderColumns,
  CUSTOMER_IMPORT_FIELDS,
  DbAccountProvider,
  editProposedAction,
  enqueueJob,
  FakeEmbedder,
  getPolicyRules,
  GeminiEmbedder,
  hashDocument,
  ingestDocument,
  listApiKeys,
  listPolicies,
  markActionDone,
  parseCustomerFile,
  previewCustomerImport,
  suggestColumnMapping,
  rejectAction,
  rejectReply,
  removeMember,
  rerunTicketAgent,
  revokeApiKey,
  rotateInboundSecret,
  rotateWidgetSecret,
  deleteDocument,
  reingestDocumentUrl,
  searchDocuments,
  setAutonomyMode,
  setTicketStatus,
  setTicketTag,
  queueHumanReply,
  updateChannelSettings,
  updateCustomerRecord,
  updateMemberRole,
  updateTenantName,
  updateTenantWebsite,
  updatePendingReplyBody,
  appendManualReply,
  withTenant,
  MemberRoleSchema,
  type MemberRole,
} from '@support-agent/db';
import {
  requirePermission,
  requirePermissionOrThrow,
  requireSession,
  type TenantContext,
} from '../../lib/auth.ts';

export interface ActionResult {
  ok: boolean;
  message?: string;
  data?: unknown;
}

function fail(error: unknown): ActionResult {
  if (error instanceof Error && error.name === 'AuthError') {
    return { ok: false, message: 'You do not have permission to do that.' };
  }
  return { ok: false, message: 'Something went wrong. Please try again.' };
}

async function ctx(permission: Permission): Promise<TenantContext> {
  return requirePermissionOrThrow(permission);
}

// Repository mutations validate the actor as an email for audit rows; fall
// back to a deterministic placeholder when the Supabase user has no email.
function actorEmail(c: TenantContext): string {
  return c.user.email ?? `user-${c.user.id}@users.example.com`;
}

function refresh() {
  revalidatePath('/', 'layout');
}

// ---------- Approvals ----------

export async function approveActionAction(actionId: string): Promise<ActionResult> {
  try {
    const c = await ctx('approvals.decide');
    const result = await approveActionManual(c.tenantId, actionId, actorEmail(c));
    refresh();
    return result.ok
      ? { ok: true, message: 'Approved. Execution is not connected yet; carry this out manually.' }
      : { ok: false, message: result.message };
  } catch (error) {
    return fail(error);
  }
}

export async function rejectActionAction(actionId: string, reason: string): Promise<ActionResult> {
  try {
    const c = await ctx('approvals.decide');
    const result = await rejectAction(c.tenantId, actionId, actorEmail(c), reason);
    refresh();
    return result.ok ? { ok: true } : { ok: false, message: result.message };
  } catch (error) {
    return fail(error);
  }
}

export async function editActionAction(
  actionId: string,
  edit: { amountCents?: number; planTarget?: string },
): Promise<ActionResult> {
  try {
    const c = await ctx('approvals.decide');
    const result = await editProposedAction(
      c.tenantId,
      actionId,
      edit,
      actorEmail(c),
    );
    refresh();
    return result.ok ? { ok: true } : { ok: false, message: result.message };
  } catch (error) {
    return fail(error);
  }
}

export async function markActionDoneAction(actionId: string): Promise<ActionResult> {
  try {
    const c = await ctx('actions.mark_done');
    const result = await markActionDone(c.tenantId, actionId, actorEmail(c));
    refresh();
    return result.ok ? { ok: true } : { ok: false, message: result.message };
  } catch (error) {
    return fail(error);
  }
}

export async function approveReplyAction(outboundId: string): Promise<ActionResult> {
  try {
    const c = await ctx('approvals.decide');
    const ok = await approveReply(c.tenantId, outboundId, c.user.id);
    refresh();
    return ok ? { ok: true } : { ok: false, message: 'Reply is no longer pending.' };
  } catch (error) {
    return fail(error);
  }
}

export async function rejectReplyAction(outboundId: string, reason: string): Promise<ActionResult> {
  try {
    const c = await ctx('approvals.decide');
    const ok = await rejectReply(c.tenantId, outboundId, actorEmail(c), reason);
    refresh();
    return ok ? { ok: true } : { ok: false, message: 'Reply is no longer pending.' };
  } catch (error) {
    return fail(error);
  }
}

export async function batchDecideApprovalsAction(
  items: { id: string; kind: 'action' | 'reply' }[],
  decision: 'approve' | 'reject',
  reason?: string,
): Promise<ActionResult> {
  try {
    const c = await ctx('approvals.decide');
    const note = reason?.trim() ?? '';
    if (decision === 'reject' && note === '') {
      return { ok: false, message: 'A reason is required to reject.' };
    }
    let approved = 0;
    let rejected = 0;
    const failed: string[] = [];
    for (const item of items) {
      const result =
        item.kind === 'action'
          ? decision === 'approve'
            ? await approveActionManual(c.tenantId, item.id, actorEmail(c))
            : await rejectAction(c.tenantId, item.id, actorEmail(c), note)
          : decision === 'approve'
            ? { ok: await approveReply(c.tenantId, item.id, c.user.id) }
            : { ok: await rejectReply(c.tenantId, item.id, actorEmail(c), note) };
      if (!result.ok) {
        failed.push(item.id);
      } else if (decision === 'approve') {
        approved += 1;
      } else {
        rejected += 1;
      }
    }
    refresh();
    const done = decision === 'approve' ? approved : rejected;
    const verb = decision === 'approve' ? 'Approved' : 'Rejected';
    const base = `${verb} ${done} of ${items.length}.`;
    return failed.length === 0
      ? { ok: true, message: base }
      : { ok: true, message: `${base} ${failed.length} could not be decided (no longer pending?).` };
  } catch (error) {
    return fail(error);
  }
}

export async function editReplyAction(outboundId: string, body: string): Promise<ActionResult> {
  try {
    const c = await ctx('approvals.decide');
    const ok = await updatePendingReplyBody(c.tenantId, outboundId, body);
    refresh();
    return ok ? { ok: true } : { ok: false, message: 'Reply is no longer pending.' };
  } catch (error) {
    return fail(error);
  }
}

// ---------- Tickets ----------

export async function setTicketTagAction(ticketId: string, tag: string): Promise<ActionResult> {
  try {
    const c = await ctx('tickets.write');
    const parsed = TicketTagSchema.parse(tag);
    const ok = await setTicketTag(c.tenantId, ticketId, parsed);
    refresh();
    return ok ? { ok: true } : { ok: false, message: 'Ticket not found.' };
  } catch (error) {
    return fail(error);
  }
}

export async function setTicketStatusAction(ticketId: string, status: string): Promise<ActionResult> {
  try {
    const c = await ctx('tickets.write');
    const parsed = z
      .enum(['open', 'waiting_approval', 'answered', 'resolved', 'handed_off'])
      .parse(status);
    const ok = await setTicketStatus(c.tenantId, ticketId, parsed);
    refresh();
    return ok ? { ok: true } : { ok: false, message: 'Ticket not found or already resolved.' };
  } catch (error) {
    return fail(error);
  }
}

export async function addTicketNoteAction(ticketId: string, body: string): Promise<ActionResult> {
  try {
    const c = await ctx('tickets.write');
    const id = await appendManualReply(c.tenantId, ticketId, body, actorEmail(c));
    refresh();
    return id ? { ok: true } : { ok: false, message: 'Ticket not found.' };
  } catch (error) {
    return fail(error);
  }
}

export async function sendTicketReplyAction(ticketId: string, body: string): Promise<ActionResult> {
  try {
    const c = await ctx('tickets.write');
    const result = await queueHumanReply(c.tenantId, ticketId, body, actorEmail(c));
    refresh();
    return result.ok
      ? { ok: true, message: 'Reply queued for delivery.' }
      : { ok: false, message: result.message };
  } catch (error) {
    return fail(error);
  }
}

export async function rerunTicketAction(ticketId: string): Promise<ActionResult> {
  try {
    const c = await ctx('tickets.write');
    const result = await rerunTicketAgent(c.tenantId, ticketId);
    refresh();
    if (result.ok) return { ok: true, message: 'Agent re-run queued.' };
    return {
      ok: false,
      message:
        result.code === 'rerun_limit'
          ? 'Re-run limit reached (3 per day).'
          : 'A run is already queued for this ticket.',
    };
  } catch (error) {
    return fail(error);
  }
}

// ---------- Autonomy ----------

export async function setAutonomyAction(
  actionType: string,
  mode: string,
  confirmText: string,
): Promise<ActionResult> {
  try {
    const c = await ctx('autonomy.edit');
    const type = ActionTypeSchema.parse(actionType);
    const parsedMode = z.enum(['suggest', 'approve', 'automatic']).parse(mode);
    if (parsedMode === 'automatic' && confirmText !== type) {
      return { ok: false, message: `Type "${type}" to confirm automatic mode.` };
    }
    await setAutonomyMode(c.tenantId, type, parsedMode, actorEmail(c));
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// ---------- Policy ----------

// PolicyRuleSchema requires a stable id; dashboard-supplied rules get one.
function parseRulesJson(rulesJson: string): z.infer<typeof PolicyRuleSchema>[] {
  const raw = z.array(z.record(z.unknown())).parse(JSON.parse(rulesJson));
  return raw.map((rule, index) =>
    PolicyRuleSchema.parse({
      ...rule,
      id: typeof rule.id === 'string' && rule.id.length > 0 ? rule.id : `rule-${index}`,
    }),
  );
}

export async function savePolicyDraftAction(rulesJson: string): Promise<ActionResult> {
  try {
    const c = await ctx('policy.edit');
    const rules = z.array(PolicyRuleSchema).min(1).max(100).parse(parseRulesJson(rulesJson));
    const existing = await listPolicies(c.tenantId);
    const nextVersion = Math.max(0, ...existing.map(p => p.version)) + 1;
    const draft = await createDraftPolicy(c.tenantId, { version: nextVersion, rules });
    refresh();
    return { ok: true, data: { policyId: draft.id, version: draft.version } };
  } catch (error) {
    return fail(error);
  }
}

export async function activatePolicyAction(policyId: string): Promise<ActionResult> {
  try {
    const c = await ctx('policy.activate');
    await activatePolicy(c.tenantId, policyId);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function activatePolicyFormAction(formData: FormData): Promise<void> {
  const c = await ctx('policy.activate');
  const policyId = z.string().uuid().parse(formData.get('policyId'));
  await activatePolicy(c.tenantId, policyId);
  refresh();
}

export async function restorePolicyVersionFormAction(formData: FormData): Promise<void> {
  const c = await ctx('policy.edit');
  const policyId = z.string().uuid().parse(formData.get('policyId'));
  const ruleViews = await getPolicyRules(c.tenantId, policyId);
  const rules = z.array(PolicyRuleSchema).min(1).parse(
    ruleViews.map(r => ({
      id: r.id,
      priority: r.priority,
      conditions: r.conditions,
      outcome: r.outcome,
      retentionOffers: r.retentionOffers,
      sourceLine: r.sourceLine,
    })),
  );
  const existing = await listPolicies(c.tenantId);
  const nextVersion = Math.max(0, ...existing.map(p => p.version)) + 1;
  await createDraftPolicy(c.tenantId, { version: nextVersion, rules });
  refresh();
}

const PolicyTestInputSchema = z.object({
  customerRef: z.string().min(1).max(500).nullable(),
  policyId: z.string().uuid(),
  actionType: ActionTypeSchema,
  amountCents: z.number().int().nonnegative().nullable(),
  reason: z.string().min(1).max(2000),
});

export async function testPolicyScenarioAction(input: unknown): Promise<ActionResult> {
  try {
    const c = await ctx('policy.read');
    const parsed = PolicyTestInputSchema.parse(input);
    let facts: z.infer<typeof PolicyFactsSchema>;
    if (parsed.customerRef !== null) {
      const provider = new DbAccountProvider({ tenantId: c.tenantId });
      try {
        facts = await provider.getAccount(parsed.customerRef);
      } catch {
        return { ok: false, message: 'No customer record matches that reference.' };
      }
    } else {
      facts = PolicyFactsSchema.parse({
        planName: 'pro',
        amountPaidCents: 9900,
        daysSincePayment: 10,
        usageLevel: 'low',
        priorRefundCount: 0,
        subscriptionStatus: 'active',
        retentionOfferState: 'none',
      });
    }
    const ruleViews = await getPolicyRules(c.tenantId, parsed.policyId);
    const rules = z.array(PolicyRuleSchema).parse(
      ruleViews.map(r => ({
        id: r.id,
        priority: r.priority,
        conditions: r.conditions,
        outcome: r.outcome,
        retentionOffers: r.retentionOffers,
        sourceLine: r.sourceLine,
      })),
    );
    const verification = verifyProposal(
      {
        actionType: parsed.actionType,
        amountCents: parsed.amountCents,
        reason: parsed.reason,
      },
      facts,
      rules,
    );
    const winningSourceLine =
      rules.find(r => r.id === verification.decision.winningRule)?.sourceLine ?? null;
    return { ok: true, data: { ...verification, winningSourceLine } };
  } catch {
    return { ok: false, message: 'Invalid policy test input.' };
  }
}

export async function testPolicyAction(
  rulesJson: string,
  factsJson: string,
  proposalJson: string,
): Promise<ActionResult> {
  try {
    const c = await ctx('policy.read');
    void c;
    const rules = parseRulesJson(rulesJson);
    const facts = PolicyFactsSchema.parse(JSON.parse(factsJson));
    const proposal = z
      .object({
        actionType: z.enum(['password_reset', 'plan_change', 'refund', 'cancellation']),
        amountCents: z.number().int().nullable(),
        reason: z.string().min(1),
      })
      .parse(JSON.parse(proposalJson));
    const decision = evaluatePolicy(rules, proposal, facts);
    return { ok: true, data: decision };
  } catch {
    return { ok: false, message: 'Invalid policy test input.' };
  }
}

// ---------- Docs ----------

export async function ingestDocUrlsAction(
  urls: string[],
  kind: 'primary' | 'extra' = 'primary',
): Promise<ActionResult> {
  try {
    const c = await ctx('docs.manage');
    const parsed = z.array(z.string().url().max(2000)).min(1).max(20).parse(urls);
    const docKind = z.enum(['primary', 'extra']).parse(kind);
    // Cheap pre-check: reject obviously private hosts before queueing; the
    // worker's ingestion performs the full SSRF guard after DNS resolution.
    for (const url of parsed) {
      const host = new URL(url).hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '169.254.169.254' ||
        host.endsWith('.local') ||
        host.endsWith('.internal')
      ) {
        return { ok: false, message: `Refusing private address: ${host}` };
      }
    }
    await enqueueJob(c.tenantId, 'ingest_docs', { urls: parsed, kind: docKind });
    refresh();
    return { ok: true, message: 'Ingestion queued.' };
  } catch (error) {
    return fail(error);
  }
}

export async function uploadDocFilesAction(formData: FormData): Promise<ActionResult> {
  try {
    const c = await ctx('docs.manage');
    const files = formData.getAll('files').filter((f): f is File => f instanceof File);
    if (files.length === 0 || files.length > 50) {
      return { ok: false, message: 'Provide between 1 and 50 files.' };
    }
    const kindField = formData.get('kind');
    const docKind = kindField === 'extra' ? 'extra' : 'primary';
    const embedder =
      process.env.GEMINI_API_KEY && process.env.GEMINI_EMBEDDING_MODEL
        ? new GeminiEmbedder({
            apiKey: process.env.GEMINI_API_KEY,
            model: process.env.GEMINI_EMBEDDING_MODEL,
          })
        : null;
    if (!embedder) {
      return { ok: false, message: 'Document embeddings are not configured (GEMINI_* missing).' };
    }
    const results: { name: string; ok: boolean; error?: string }[] = [];
    for (const file of files) {
      const name = file.name.toLowerCase();
      const allowed = name.endsWith('.md') || name.endsWith('.txt') || name.endsWith('.html');
      if (!allowed || file.size > 1024 * 1024) {
        results.push({ name: file.name, ok: false, error: 'unsupported type or >1MB' });
        continue;
      }
      try {
        const content = await file.text();
        await ingestDocument({
          tenantId: c.tenantId,
          source: 'file',
          urlOrPath: file.name,
          title: file.name,
          content,
          contentHash: hashDocument(content),
          kind: docKind,
          embedder,
        });
        results.push({ name: file.name, ok: true });
      } catch {
        results.push({ name: file.name, ok: false, error: 'ingest failed' });
      }
    }
    refresh();
    return { ok: true, data: results };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteDocAction(documentId: string): Promise<ActionResult> {
  try {
    const c = await ctx('docs.manage');
    const ok = await deleteDocument(c.tenantId, documentId);
    refresh();
    return ok ? { ok: true, message: 'Document deleted.' } : { ok: false, message: 'Document not found.' };
  } catch (error) {
    return fail(error);
  }
}

export async function reingestDocAction(documentId: string): Promise<ActionResult> {
  try {
    const c = await ctx('docs.manage');
    const result = await reingestDocumentUrl(c.tenantId, documentId);
    refresh();
    return result.ok
      ? { ok: true, message: 'Re-ingestion queued.' }
      : { ok: false, message: result.message };
  } catch (error) {
    return fail(error);
  }
}

export async function testDocSearchAction(query: string): Promise<ActionResult> {
  try {
    const c = await ctx('docs.read');
    const embedder =
      process.env.GEMINI_API_KEY && process.env.GEMINI_EMBEDDING_MODEL
        ? new GeminiEmbedder({
            apiKey: process.env.GEMINI_API_KEY,
            model: process.env.GEMINI_EMBEDDING_MODEL,
          })
        : null;
    if (!embedder) {
      return { ok: false, message: 'Document embeddings are not configured (GEMINI_* missing).' };
    }
    const result = await withTenant(c.tenantId, client =>
      searchDocuments(client, c.tenantId, query, embedder),
    );
    return { ok: true, data: result };
  } catch (error) {
    return fail(error);
  }
}

// ---------- Customers ----------

export async function detectCustomerColumnsAction(
  csv: string,
): Promise<ActionResult> {
  try {
    await ctx('customers.manage');
    const trimmed = csv.trim();
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      return {
        ok: false,
        message: 'JSON imports already use our field names — click Preview directly.',
      };
    }
    const columns = csvHeaderColumns(csv);
    if (columns.length === 0) {
      return { ok: false, message: 'No header row found — paste CSV with a header line.' };
    }
    return {
      ok: true,
      data: {
        columns,
        suggested: suggestColumnMapping(columns),
        fields: CUSTOMER_IMPORT_FIELDS,
        required: ['customer_ref', 'plan_name', 'subscription_status', 'amount_paid_cents'],
      },
    };
  } catch (error) {
    return fail(error);
  }
}

export async function previewCustomersCsvAction(
  csv: string,
  mapping?: Record<string, string>,
): Promise<ActionResult> {
  try {
    const c = await ctx('customers.manage');
    const parsed = parseCustomerFile('customers.csv', csv, [], mapping ?? {});
    const plan = await previewCustomerImport(c.tenantId, parsed.records);
    const issues = parsed.issues.slice(0, 20).map(i => ({
      row: i.row,
      fields: i.fields,
    }));
    return {
      ok: true,
      data: {
        counts: {
          inserted: plan.toInsert.length,
          updated: plan.toUpdate.length,
          unchanged: plan.unchanged,
        },
        issues,
        totalIssues: parsed.issues.length,
      },
    };
  } catch (error) {
    return fail(error);
  }
}

export async function applyCustomersCsvAction(
  csv: string,
  mapping?: Record<string, string>,
): Promise<ActionResult> {
  try {
    const c = await ctx('customers.manage');
    const parsed = parseCustomerFile('customers.csv', csv, [], mapping ?? {});
    if (parsed.records.length === 0) {
      return { ok: false, message: 'No valid customer rows found.' };
    }
    const counts = await applyCustomerImport(c.tenantId, parsed.records);
    refresh();
    return { ok: true, data: counts };
  } catch (error) {
    return fail(error);
  }
}

export async function updateCustomerAction(
  customerRef: string,
  record: Parameters<typeof updateCustomerRecord>[2],
): Promise<ActionResult> {
  try {
    const c = await ctx('customers.manage');
    const ok = await updateCustomerRecord(
      c.tenantId,
      customerRef,
      record,
      actorEmail(c),
    );
    refresh();
    return ok ? { ok: true } : { ok: false, message: 'Customer not found.' };
  } catch (error) {
    return fail(error);
  }
}

// ---------- Channels ----------

export async function updateChannelSettingsAction(
  update: Parameters<typeof updateChannelSettings>[1],
): Promise<ActionResult> {
  try {
    const c = await ctx('channels.manage');
    const ok = await updateChannelSettings(c.tenantId, update);
    refresh();
    return ok ? { ok: true } : { ok: false, message: 'Channels are not initialized.' };
  } catch (error) {
    return fail(error);
  }
}

export async function rotateWidgetSecretAction(): Promise<ActionResult> {
  try {
    const c = await ctx('channels.manage');
    const secret = await rotateWidgetSecret(c.tenantId);
    return { ok: true, data: { widgetSecret: secret } };
  } catch (error) {
    return fail(error);
  }
}

export async function rotateInboundSecretAction(): Promise<ActionResult> {
  try {
    const c = await ctx('channels.manage');
    const secret = await rotateInboundSecret(c.tenantId);
    return { ok: true, data: { inboundSecret: secret } };
  } catch (error) {
    return fail(error);
  }
}

// ---------- API keys ----------

export async function createKeyAction(input: {
  name: string;
  kind: 'read' | 'write' | 'approver';
  tools: string[];
  scopes: string[];
  expiresDays?: number;
  approverConfirmed: boolean;
}): Promise<ActionResult> {
  try {
    const c = await ctx(input.kind === 'approver' ? 'keys.approver' : 'keys.manage');
    const registry = createSupportToolRegistry({
      accountProvider: new FakeAccountProvider(),
      executor: new FakeExecutor(),
      embedder: new FakeEmbedder(),
    });
    const expiresAt = input.expiresDays
      ? new Date(Date.now() + input.expiresDays * 86_400_000)
      : null;
    const created = await createApiKey({
      tenantId: c.tenantId,
      name: input.name,
      kind: input.kind,
      allowedTools: input.tools,
      scopes: z.array(ApiKeyScopeSchema).parse(input.scopes),
      createdVia: 'dashboard',
      approverConfirmedByHuman: input.approverConfirmed,
      expiresAt,
      availableTools: registry.list(),
    });
    refresh();
    return {
      ok: true,
      data: { key: created.key, prefix: created.prefix, name: input.name },
    };
  } catch (error) {
    return fail(error);
  }
}

export async function revokeKeyAction(prefix: string): Promise<ActionResult> {
  try {
    const c = await ctx('keys.manage');
    const keys = await listApiKeys(c.tenantId);
    const key = keys.find(k => k.prefix === prefix);
    if (!key) return { ok: false, message: 'Key not found.' };
    if (key.kind === 'approver') {
      requirePermission(c, 'keys.approver');
    }
    const ok = await revokeApiKey(c.tenantId, prefix);
    refresh();
    return ok ? { ok: true } : { ok: false, message: 'Key not found or already revoked.' };
  } catch (error) {
    return fail(error);
  }
}

// ---------- Members ----------

export async function updateMemberRoleAction(
  userId: string,
  role: string,
): Promise<ActionResult> {
  try {
    const c = await ctx('members.manage');
    const parsedRole = MemberRoleSchema.parse(role) as MemberRole;
    const ok = await updateMemberRole(c.tenantId, userId, parsedRole);
    refresh();
    return ok ? { ok: true } : { ok: false, message: 'Member not found.' };
  } catch (error) {
    return fail(error);
  }
}

export async function removeMemberAction(userId: string): Promise<ActionResult> {
  try {
    const c = await ctx('members.manage');
    const ok = await removeMember(c.tenantId, userId);
    refresh();
    return ok ? { ok: true } : { ok: false, message: 'Member not found.' };
  } catch (error) {
    return fail(error);
  }
}

export async function addMemberAction(input: {
  email: string;
  userId: string;
  role: string;
}): Promise<ActionResult> {
  try {
    const c = await ctx('members.manage');
    const member = await addMember(c.tenantId, {
      userId: input.userId,
      email: input.email,
      role: MemberRoleSchema.parse(input.role),
    });
    refresh();
    return { ok: true, data: member };
  } catch (error) {
    return fail(error);
  }
}

// ---------- Settings ----------

export async function updateCompanyProfileAction(input: {
  name: string;
  website: string;
}): Promise<ActionResult> {
  try {
    const c = await ctx('channels.manage');
    const name = z.string().trim().min(1).max(200).parse(input.name);
    const website = z.string().trim().max(500).parse(input.website);
    await updateTenantName(c.tenantId, name);
    await updateTenantWebsite(c.tenantId, website);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function updateSpendCapAction(dailyCapUsd: number | null): Promise<ActionResult> {
  try {
    const c = await ctx('channels.manage');
    const micro =
      dailyCapUsd === null
        ? null
        : Math.round(z.number().positive().max(10000).parse(dailyCapUsd) * 1_000_000);
    const ok = await updateChannelSettings(c.tenantId, { dailyCostCapMicro: micro });
    refresh();
    return ok ? { ok: true } : { ok: false, message: 'Channels are not set up yet.' };
  } catch (error) {
    return fail(error);
  }
}

// ---------- Session / tenant ----------

export async function switchTenantAction(formData: FormData): Promise<void> {
  const tenantId = z.string().uuid().parse(formData.get('tenantId'));
  const c = await requireSession();
  const isMember = c.memberships.some(m => m.tenantId === tenantId);
  if (!isMember) {
    redirect('/');
  }
  const store = await cookies();
  store.set('sa_tenant', tenantId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  redirect('/');
}

export async function signOutAction(): Promise<void> {
  const { createClient } = await import('../../lib/supabase/server.ts');
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect('/login');
}

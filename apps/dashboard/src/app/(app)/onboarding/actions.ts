'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  appendMessage,
  countCustomers,
  countDocuments,
  createTicket,
  createSupportToolRegistry,
  DbAccountProvider,
  FakeEmbedder,
  GeminiEmbedder,
  getTenantProfile,
  listPolicies,
  setTenantLaunchStatus,
  updateTenantName,
  updateTicketStatus,
} from '@support-agent/db';
import {
  FakeExecutor,
} from '@support-agent/executors';
import {
  FakeModelClient,
  GeminiModelClient,
  runAgent,
} from '@support-agent/agent';
import { requireSession, type TenantContext } from '../../../lib/auth.ts';

export interface OnboardingActionResult {
  ok: boolean;
  message?: string;
  data?: unknown;
}

function fail(error: unknown): OnboardingActionResult {
  if (error instanceof z.ZodError) {
    return { ok: false, message: 'Invalid input.' };
  }
  const message = error instanceof Error ? error.message : '';
  if (message === 'launch_requirements') {
    return {
      ok: false,
      message: 'Launch needs at least one ingested document and an active policy.',
    };
  }
  if (message === 'forbidden') {
    return { ok: false, message: 'Only the workspace owner can do that.' };
  }
  return { ok: false, message: 'Something went wrong. Please try again.' };
}

async function memberCtx(): Promise<TenantContext> {
  const ctx = await requireSession();
  if (ctx.role === 'viewer') {
    throw new Error('forbidden');
  }
  return ctx;
}

function refresh() {
  revalidatePath('/onboarding');
  revalidatePath('/');
}

export async function updateWorkspaceNameAction(name: string): Promise<OnboardingActionResult> {
  try {
    const c = await memberCtx();
    await updateTenantName(c.tenantId, name);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function launchTenantAction(): Promise<OnboardingActionResult> {
  try {
    const c = await requireSession();
    if (c.role !== 'owner') {
      return { ok: false, message: 'Only the workspace owner can launch.' };
    }
    await setTenantLaunchStatus(c.tenantId, 'live', c.user.id);
    refresh();
    return { ok: true, message: 'Launched — the widget and email channel are now live.' };
  } catch (error) {
    return fail(error);
  }
}

export async function pauseTenantAction(): Promise<OnboardingActionResult> {
  try {
    const c = await requireSession();
    if (c.role !== 'owner') {
      return { ok: false, message: 'Only the workspace owner can pause.' };
    }
    await setTenantLaunchStatus(c.tenantId, 'draft', c.user.id);
    refresh();
    return { ok: true, message: 'Paused — the agent no longer serves real customers.' };
  } catch (error) {
    return fail(error);
  }
}

export interface OnboardingStatus {
  tenantName: string;
  launchStatus: 'draft' | 'live';
  documentCount: number;
  customerCount: number;
  hasActivePolicy: boolean;
}

export async function onboardingStatusAction(): Promise<OnboardingStatus | null> {
  try {
    const c = await requireSession();
    const [profile, docs, customers, policies] = await Promise.all([
      getTenantProfile(c.tenantId),
      countDocuments(c.tenantId),
      countCustomers(c.tenantId),
      listPolicies(c.tenantId),
    ]);
    return {
      tenantName: profile.name,
      launchStatus: profile.launchStatus,
      documentCount: docs,
      customerCount: customers,
      hasActivePolicy: policies.some(p => p.status === 'active'),
    };
  } catch {
    return null;
  }
}

export interface TestChatResult {
  ok: boolean;
  reply?: string;
  decision?: string;
  error?: string;
}

const TEST_TOOLS = [
  'get_account_status',
  'get_policy',
  'search_docs',
  'list_tickets',
] as const;

/**
 * Test chat: runs the real agent on this tenant's docs in a throwaway
 * 'dashboard'-channel ticket. propose_action is deliberately NOT in the tool
 * list, so the agent cannot create actions — real or proposed.
 */
export async function testChatAction(
  _prev: TestChatResult,
  formData: FormData,
): Promise<TestChatResult> {
  try {
    const c = await memberCtx();
    const message = z.string().trim().min(1).max(4000).parse(formData.get('message'));

    const apiKey = process.env.GEMINI_API_KEY;
    const modelName = process.env.GEMINI_MODEL;
    const embedModel = process.env.GEMINI_EMBEDDING_MODEL;
    const modelClient =
      apiKey && modelName
        ? new GeminiModelClient(apiKey, modelName)
        : new FakeModelClient('fake-model', [{
            parts: [{
              type: 'text' as const,
              text: JSON.stringify({
                kind: 'handoff',
                reply: 'No model is configured for test chat (GEMINI_API_KEY missing).',
                confidence: 0,
                citations: [],
                tag: 'none',
                reason: 'model_not_configured',
              }),
            }],
            inputTokens: 0,
            outputTokens: 0,
          }]);
    const embedder =
      apiKey && embedModel
        ? new GeminiEmbedder({ apiKey, model: embedModel })
        : new FakeEmbedder();

    const ticket = await createTicket({
      tenantId: c.tenantId,
      channel: 'dashboard',
      customerRef: 'test-chat',
      customerEmail: c.user.email ?? 'test@example.com',
      subject: `Test chat: ${message.slice(0, 80)}`,
      identityVerified: true,
    });
    await appendMessage({
      tenantId: c.tenantId,
      ticketId: ticket.id,
      role: 'customer',
      body: message,
      direction: 'inbound',
      metadata: { source: 'test-chat' },
    });

    const registry = createSupportToolRegistry({
      accountProvider: new DbAccountProvider({ tenantId: c.tenantId }),
      executor: new FakeExecutor(),
      embedder,
    });
    const result = await runAgent({
      ticketId: ticket.id,
      modelClient,
      invokeTool: ({ name, input }) =>
        registry.call(
          {
            tenantId: c.tenantId,
            actor: 'agent',
            allowedTools: [...TEST_TOOLS],
          },
          name,
          input,
        ),
    });

    await appendMessage({
      tenantId: c.tenantId,
      ticketId: ticket.id,
      role: 'agent',
      body: result.decision.reply,
      direction: 'internal',
      metadata: {
        source: 'test-chat',
        decision: result.decision.kind,
        confidence: result.decision.confidence,
      },
    });
    await updateTicketStatus(c.tenantId, ticket.id, 'resolved');

    return {
      ok: true,
      reply: result.decision.reply,
      decision: result.decision.kind,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message.slice(0, 200) : 'Test chat failed.',
    };
  }
}

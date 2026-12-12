import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DbModule from '@support-agent/db';
import type * as AgentModule from '@support-agent/agent';

const TENANT = '22222222-2222-4222-8222-222222222222';
const USER = { id: '11111111-1111-4111-8111-111111111111', email: 'owner@example.com' };

const requireSession = vi.hoisted(() => vi.fn());
const runAgent = vi.hoisted(() => vi.fn());
const registryCall = vi.hoisted(() =>
  vi.fn(async (_ctx: { allowedTools: string[] }, _name: string, _input: unknown) => ({
    ok: true,
    output: {},
  })),
);

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('../../../lib/auth.ts', () => ({
  requireSession,
}));

vi.mock('@support-agent/db', async importOriginal => {
  const actual = await importOriginal<typeof DbModule>();
  return {
    ...actual,
    createTicket: vi.fn(async () => ({ id: 'ticket-1' })),
    appendMessage: vi.fn(async () => 'msg-1'),
    updateTicketStatus: vi.fn(async () => undefined),
    getTenantProfile: vi.fn(async () => ({ name: 'Acme', launchStatus: 'draft' })),
    listPolicies: vi.fn(async () => []),
    countDocuments: vi.fn(async () => 0),
    countCustomers: vi.fn(async () => 0),
    updateTenantName: vi.fn(async () => true),
    setTenantLaunchStatus: vi.fn(async () => true),
    createSupportToolRegistry: vi.fn(() => ({ call: registryCall })),
    DbAccountProvider: class {},
    FakeEmbedder: class {},
    GeminiEmbedder: class {},
  };
});

vi.mock('@support-agent/agent', async importOriginal => {
  const actual = await importOriginal<typeof AgentModule>();
  return {
    ...actual,
    runAgent,
    GeminiModelClient: class {},
    FakeModelClient: class {
      constructor(public readonly name: string, public readonly responses: unknown[]) {}
    },
  };
});

import { testChatAction, launchTenantAction, pauseTenantAction } from './actions.ts';

function ctx(role: 'owner' | 'admin' | 'viewer' = 'owner') {
  return {
    user: USER,
    tenantId: TENANT,
    role,
    memberships: [],
  };
}

describe('testChatAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSession.mockResolvedValue(ctx('owner'));
    runAgent.mockImplementation(async (opts: {
      invokeTool: (i: { tenantId: string; name: string; input: unknown; allowProposal: boolean }) => Promise<unknown>;
    }) => {
      // Simulate the agent calling a tool once so the context is captured.
      await opts.invokeTool({
        tenantId: TENANT,
        name: 'search_docs',
        input: { query: 'password' },
        allowProposal: true,
      });
      return {
        runId: 'run-1',
        status: 'completed',
        decision: {
          kind: 'answer',
          reply: 'Here is the answer.',
          confidence: 0.9,
          citations: [],
          tag: 'none',
          reason: 'test',
        },
      };
    });
  });

  it('runs the agent without propose_action in the tool list', async () => {
    const fd = new FormData();
    fd.set('message', 'how do I reset my password?');
    const res = await testChatAction({ ok: false }, fd);
    expect(res.ok).toBe(true);
    expect(res.reply).toBe('Here is the answer.');
    expect(runAgent).toHaveBeenCalled();
    expect(registryCall).toHaveBeenCalled();
    // The registry context must never include propose_action.
    const contexts = registryCall.mock.calls.map(call => call[0] as { allowedTools: string[] });
    expect(contexts.length).toBeGreaterThan(0);
    for (const c of contexts) {
      expect(c.allowedTools).not.toContain('propose_action');
      expect(c.allowedTools).toContain('search_docs');
    }
  });

  it('creates no actions and marks the ticket resolved', async () => {
    const { updateTicketStatus, appendMessage } = await import('@support-agent/db');
    const fd = new FormData();
    fd.set('message', 'refund me please');
    await testChatAction({ ok: false }, fd);
    expect(updateTicketStatus).toHaveBeenCalledWith(TENANT, 'ticket-1', 'resolved');
    const roles = vi.mocked(appendMessage).mock.calls.map(c => c[0].role);
    expect(roles).toContain('customer');
    expect(roles).toContain('agent');
  });

  it('rejects viewers', async () => {
    requireSession.mockResolvedValue(ctx('viewer'));
    const fd = new FormData();
    fd.set('message', 'hi');
    const res = await testChatAction({ ok: false }, fd);
    expect(res.ok).toBe(false);
    expect(runAgent).not.toHaveBeenCalled();
  });
});

describe('launch gating actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('only owners can launch or pause', async () => {
    const { setTenantLaunchStatus } = await import('@support-agent/db');
    requireSession.mockResolvedValue(ctx('admin'));
    expect((await launchTenantAction()).ok).toBe(false);
    expect((await pauseTenantAction()).ok).toBe(false);
    expect(setTenantLaunchStatus).not.toHaveBeenCalled();

    requireSession.mockResolvedValue(ctx('owner'));
    expect((await launchTenantAction()).ok).toBe(true);
    expect(setTenantLaunchStatus).toHaveBeenCalledWith(TENANT, 'live', USER.id);
    expect((await pauseTenantAction()).ok).toBe(true);
    expect(setTenantLaunchStatus).toHaveBeenCalledWith(TENANT, 'draft', USER.id);
  });
});

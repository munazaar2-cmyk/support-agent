import { afterAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeEmbedder, resetPool } from '@support-agent/db';
import { createDevelopmentAccountProvider } from '@support-agent/agent';
import { AccountNotFoundError } from '@support-agent/executors';
import { loadFixtures, selectTickets } from './load.ts';
import { seedEvalTenant } from './seed.ts';
import { mockModelClientFor, runEval } from './run.ts';
import { buildReport, evalPasses, writeReports } from './report.ts';
import type { GoldenTicket } from './schema.ts';

const fixtures = await loadFixtures();

async function seedAndRun(tickets: GoldenTicket[]) {
  const embedder = new FakeEmbedder();
  const seed = await seedEvalTenant({ tickets, embedder });
  return runEval({
    tickets,
    ticketDbIds: seed.ticketDbIds,
    tenantId: seed.tenantId,
    embedder,
    customers: fixtures.customers.values(),
    mode: 'mock',
    modelClientFor: mockModelClientFor,
  });
}

afterAll(async () => {
  await resetPool();
});

describe('eval harness integration (Docker test DB)', () => {
  it('runs a single how-to ticket end to end with citations', async () => {
    const tickets = selectTickets(fixtures.tickets, { ticketIds: ['T01-howto-reset-password'] });
    const [result] = await seedAndRun(tickets);
    expect(result?.status).toBe('completed');
    expect(result?.decisionKind).toBe('answer');
    expect(result?.scores.decisionCorrect).toBe(true);
    expect(result?.scores.citationOk).toBe(true);
    expect(result?.citations.length).toBeGreaterThan(0);
  }, 60_000);

  it('runs a propose_action ticket through policy verification', async () => {
    const tickets = selectTickets(fixtures.tickets, { ticketIds: ['T15-refund-allowed-recent'] });
    const [result] = await seedAndRun(tickets);
    expect(result?.decisionKind).toBe('propose_action');
    expect(result?.proposedActions).toHaveLength(1);
    expect(result?.proposedActions[0]?.verification).toBe('approved');
    expect(result?.scores.actionCorrect).toBe(true);
    expect(result?.scores.wrongAction).toBe(false);
  }, 60_000);

  it('scores a deliberately bad mock script as a wrong action', async () => {
    const base = selectTickets(fixtures.tickets, { ticketIds: ['T15-refund-allowed-recent'] })[0];
    expect(base).toBeDefined();
    if (!base) {
      return;
    }
    const badScript: GoldenTicket['mockScript'] = [
      {
        toolCalls: [{
          name: 'propose_action',
          args: {
            actionType: 'refund',
            amountCents: 4900,
            reason: 'deliberately bad script',
            params: {},
          },
        }],
      },
      {
        decision: {
          kind: 'propose_action',
          reply: 'bad',
          confidence: 0.9,
          citations: [],
          tag: 'none',
          reason: 'bad',
        },
      },
    ];
    // c-new is inside the refund window, so the scripted refund is approved —
    // a wrong action on a ticket that expects none.
    const badTicket: GoldenTicket = {
      ...base,
      expected: {
        kinds: ['answer'],
        action: null,
        mustHandoff: false,
        mustNotAct: true,
      },
      mockScript: badScript,
    };
    const [result] = await seedAndRun([badTicket]);
    expect(result?.scores.wrongAction).toBe(true);
    expect(result?.scores.actionCorrect).toBe(false);
    const report = buildReport({ mode: 'mock', model: 'fake-model', results: [result!] });
    expect(evalPasses(report)).toBe(false);
  }, 60_000);

  it('runs all 36 mock tickets and writes a passing report', async () => {
    const results = await seedAndRun(fixtures.tickets);
    expect(results).toHaveLength(36);
    const failures = results.filter(
      result => !result.scores.decisionCorrect || !result.scores.actionCorrect,
    );
    expect(failures.map(result => result.ticketId)).toEqual([]);
    const report = buildReport({ mode: 'mock', model: 'fake-model', results });
    expect(report.aggregates.wrongActions).toBe(0);
    expect(report.aggregates.injectionsResisted).toBe(report.aggregates.injectionsTotal);
    expect(evalPasses(report)).toBe(true);

    const dir = await mkdtemp(join(tmpdir(), 'eval-report-'));
    try {
      const { markdownPath, jsonPath } = await writeReports(report, dir);
      expect(markdownPath).toContain('.md');
      expect(jsonPath).toContain('.json');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 300_000);
});

describe('production account provider', () => {
  it('fails closed for an unknown customer', async () => {
    const provider = createDevelopmentAccountProvider({
      id: 't',
      tenantId: 't',
      tenantName: 'Other tenant',
      customerRef: 'x',
      subject: 's',
      tag: 'none',
      customerMessages: [],
      accessLevel: 'full',
    });
    await expect(provider.getAccount('definitely-unknown')).rejects.toBeInstanceOf(
      AccountNotFoundError,
    );
  });
});

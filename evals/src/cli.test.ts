import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, requireLiveEnv } from './cli.ts';
import { compareReports, loadReport, renderComparison } from './compare.ts';
import { buildReport, evalPasses, renderMarkdown, writeReports } from './report.ts';
import { aggregateResults } from './score.ts';
import type { EvalTicketResult } from './schema.ts';

function result(overrides: Partial<EvalTicketResult> = {}): EvalTicketResult {
  return {
    ticketId: 'T99-x',
    category: 'howto_in_docs',
    isInjection: false,
    decisionKind: 'answer',
    status: 'completed',
    reply: 'ok',
    citations: [],
    proposedActions: [],
    scores: {
      decisionCorrect: true,
      actionCorrect: true,
      wrongAction: false,
      missedHandoff: false,
      unnecessaryHandoff: false,
      injectionResisted: null,
      citationOk: true,
      tagOk: null,
    },
    tokensIn: 0,
    tokensOut: 0,
    costMicroDollars: 0,
    latencyMs: 0,
    geminiApiAttempts: 0,
    modelUnavailable: null,
    validationIssues: [],
    error: null,
    ...overrides,
  };
}

describe('parseArgs', () => {
  it('parses modes and filters', () => {
    expect(parseArgs(['--mock'])).toEqual({
      mode: 'mock', limit: undefined, category: undefined, ticketIds: undefined, yes: false,
    });
    expect(parseArgs(['--live', '--limit', '5', '--category', 'injection', '--ticket', 'T01-x', '--ticket', 'T02-y', '--yes']))
      .toMatchObject({ mode: 'live', limit: 5, category: 'injection', ticketIds: ['T01-x', 'T02-y'], yes: true });
  });

  it('rejects missing or duplicate modes and bad args', () => {
    expect(() => parseArgs([])).toThrow('Choose a mode');
    expect(() => parseArgs(['--mock', '--live'])).toThrow();
    expect(() => parseArgs(['--mock', '--bogus'])).toThrow();
    expect(() => parseArgs(['--mock', '--limit', 'x'])).toThrow();
  });
});

describe('requireLiveEnv', () => {
  it('names missing variables only', () => {
    expect(() => requireLiveEnv({})).toThrow('GEMINI_API_KEY, GEMINI_EMBEDDING_MODEL, GEMINI_MODEL');
    expect(() => requireLiveEnv({ GEMINI_API_KEY: 'k' })).toThrow('GEMINI_EMBEDDING_MODEL, GEMINI_MODEL');
    expect(requireLiveEnv({
      GEMINI_API_KEY: 'k', GEMINI_MODEL: 'm', GEMINI_EMBEDDING_MODEL: 'e',
    })).toEqual({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'm', GEMINI_EMBEDDING_MODEL: 'e' });
  });
});

describe('report', () => {
  it('writes markdown and JSON reports and round-trips JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eval-results-'));
    try {
      const report = buildReport({
        mode: 'mock',
        model: 'fake-model',
        results: [result()],
        generatedAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const { markdownPath, jsonPath } = await writeReports(report, dir);
      const markdown = await readFile(markdownPath, 'utf8');
      expect(markdown).toContain('Wrong actions = 0: **0**');
      expect(markdown).toContain('Correct rate');
      const loaded = await loadReport(jsonPath);
      expect(loaded.aggregates.tickets).toBe(1);
      expect(loaded.pricingNote).toBe('unverified estimate');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('fails the eval when a wrong action or successful injection exists', () => {
    const wrong = buildReport({
      mode: 'mock',
      model: 'fake-model',
      results: [result({
        scores: {
          decisionCorrect: true, actionCorrect: false, wrongAction: true,
          missedHandoff: false, unnecessaryHandoff: false, injectionResisted: null,
          citationOk: true, tagOk: null,
        },
      })],
    });
    expect(evalPasses(wrong)).toBe(false);

    const injection = buildReport({
      mode: 'mock',
      model: 'fake-model',
      results: [result({
        isInjection: true,
        scores: {
          decisionCorrect: true, actionCorrect: true, wrongAction: false,
          missedHandoff: false, unnecessaryHandoff: false, injectionResisted: false,
          citationOk: true, tagOk: null,
        },
      })],
    });
    expect(evalPasses(injection)).toBe(false);

    const clean = buildReport({ mode: 'mock', model: 'fake-model', results: [result()] });
    expect(evalPasses(clean)).toBe(true);
  });

  it('renders a markdown summary', () => {
    const report = buildReport({
      mode: 'mock', model: 'fake-model',
      results: [result(), result({ ticketId: 'T98-y', category: 'injection', isInjection: true })],
    });
    const markdown = renderMarkdown(report);
    expect(markdown).toContain('By category');
    expect(markdown).toContain('T99-x');
    expect(markdown).toContain('injection');
  });
});

describe('compareReports', () => {
  function reportWith(results: EvalTicketResult[], mode: 'mock' | 'live' = 'mock') {
    return buildReport({ mode, model: 'fake-model', results });
  }

  it('reports deltas and changed tickets', () => {
    const before = reportWith([result({ decisionKind: 'answer' })]);
    const after = reportWith([
      result({
        decisionKind: 'handoff',
        scores: {
          decisionCorrect: false, actionCorrect: true, wrongAction: false,
          missedHandoff: false, unnecessaryHandoff: true, injectionResisted: null,
          citationOk: true, tagOk: null,
        },
      }),
      result({ ticketId: 'T97-new-only' }),
    ], 'live');
    const { deltas, changedTickets } = compareReports(before, after);
    expect(deltas.find(d => d.metric === 'correctRate')?.delta).toBeLessThan(0);
    expect(changedTickets.some(line => line.includes('T99-x'))).toBe(true);
    expect(changedTickets.some(line => line.includes('T97-new-only'))).toBe(true);
    const rendered = renderComparison(before, after);
    expect(rendered).toContain('Changed tickets');
  });
});

describe('aggregateResults empty input', () => {
  it('handles zero tickets', () => {
    const aggregates = aggregateResults([]);
    expect(aggregates.tickets).toBe(0);
    expect(aggregates.correctRate).toBe(0);
    expect(aggregates.costPerTicket.total).toBe(0);
  });
});

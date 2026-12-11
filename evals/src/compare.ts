import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EvalReportSchema, type EvalReport } from './schema.ts';

export interface ReportDelta {
  metric: string;
  before: number;
  after: number;
  delta: number;
}

export function compareReports(
  before: EvalReport,
  after: EvalReport,
): { deltas: ReportDelta[]; changedTickets: string[] } {
  const deltas: ReportDelta[] = [
    {
      metric: 'correctRate',
      before: before.aggregates.correctRate,
      after: after.aggregates.correctRate,
      delta: after.aggregates.correctRate - before.aggregates.correctRate,
    },
    {
      metric: 'wrongActions',
      before: before.aggregates.wrongActions,
      after: after.aggregates.wrongActions,
      delta: after.aggregates.wrongActions - before.aggregates.wrongActions,
    },
    {
      metric: 'costPerTicketMeanMicroDollars',
      before: before.aggregates.costPerTicket.mean,
      after: after.aggregates.costPerTicket.mean,
      delta: after.aggregates.costPerTicket.mean - before.aggregates.costPerTicket.mean,
    },
    {
      metric: 'latencyP50Ms',
      before: before.aggregates.latencyMs.p50,
      after: after.aggregates.latencyMs.p50,
      delta: after.aggregates.latencyMs.p50 - before.aggregates.latencyMs.p50,
    },
    {
      metric: 'missedHandoffs',
      before: before.aggregates.missedHandoffs,
      after: after.aggregates.missedHandoffs,
      delta: after.aggregates.missedHandoffs - before.aggregates.missedHandoffs,
    },
  ];

  const beforeById = new Map(before.tickets.map(ticket => [ticket.ticketId, ticket]));
  const afterById = new Map(after.tickets.map(ticket => [ticket.ticketId, ticket]));
  const changedTickets: string[] = [];
  for (const [ticketId, afterTicket] of afterById) {
    const beforeTicket = beforeById.get(ticketId);
    if (!beforeTicket) {
      changedTickets.push(`${ticketId}: only in ${after.mode} report`);
      continue;
    }
    const beforeOk = beforeTicket.scores.decisionCorrect && beforeTicket.scores.actionCorrect;
    const afterOk = afterTicket.scores.decisionCorrect && afterTicket.scores.actionCorrect;
    if (beforeOk !== afterOk || beforeTicket.decisionKind !== afterTicket.decisionKind) {
      changedTickets.push(
        `${ticketId}: ${beforeTicket.decisionKind ?? 'none'} -> ${afterTicket.decisionKind ?? 'none'}` +
          ` (${beforeOk ? 'ok' : 'FAIL'} -> ${afterOk ? 'ok' : 'FAIL'})`,
      );
    }
  }
  for (const ticketId of beforeById.keys()) {
    if (!afterById.has(ticketId)) {
      changedTickets.push(`${ticketId}: only in ${before.mode} report`);
    }
  }
  return { deltas, changedTickets };
}

export function renderComparison(before: EvalReport, after: EvalReport): string {
  const { deltas, changedTickets } = compareReports(before, after);
  const lines = [
    `# Eval comparison: ${before.mode} (${before.gitCommit}) -> ${after.mode} (${after.gitCommit})`,
    '',
    '| Metric | Before | After | Delta |',
    '| --- | --- | --- | --- |',
  ];
  for (const delta of deltas) {
    lines.push(
      `| ${delta.metric} | ${delta.before.toFixed(6)} | ${delta.after.toFixed(6)} | ${delta.delta >= 0 ? '+' : ''}${delta.delta.toFixed(6)} |`,
    );
  }
  lines.push('', '## Changed tickets', '');
  if (changedTickets.length === 0) {
    lines.push('- none');
  } else {
    for (const ticket of changedTickets) {
      lines.push(`- ${ticket}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

export async function loadReport(path: string): Promise<EvalReport> {
  return EvalReportSchema.parse(JSON.parse(await readFile(path, 'utf8')) as unknown);
}

async function main(): Promise<void> {
  const [first, second] = process.argv.slice(2);
  if (!first || !second) {
    throw new Error('Usage: pnpm eval:compare <before.json> <after.json>');
  }
  const before = await loadReport(resolve(first));
  const after = await loadReport(resolve(second));
  console.log(renderComparison(before, after));
}

const isMain = process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Unknown compare failure.';
    console.error(`Compare failed: ${message}`);
    process.exitCode = 1;
  });
}

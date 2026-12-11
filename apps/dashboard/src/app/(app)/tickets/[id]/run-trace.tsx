import type { RunSummary, ToolCallRecord } from '@support-agent/db';
import { Badge } from '../../../../components/ui.tsx';
import { formatCostMicro, formatDateTime } from '../../../../lib/format.ts';

function decisionSummary(decision: unknown): string {
  if (decision && typeof decision === 'object') {
    const d = decision as Record<string, unknown>;
    const parts = [
      typeof d.kind === 'string' ? d.kind : null,
      typeof d.confidence === 'number' ? `confidence ${d.confidence.toFixed(2)}` : null,
      typeof d.reason === 'string' ? d.reason : null,
    ].filter(Boolean);
    if (parts.length > 0) return parts.join(' · ');
  }
  return 'No decision recorded.';
}

export function RunTrace({
  run,
  toolCalls,
}: {
  run: RunSummary;
  toolCalls: ToolCallRecord[];
}) {
  return (
    <details className="rounded border border-line">
      <summary className="cursor-pointer px-3 py-2 text-sm">
        <span className="font-medium">Run {run.id.slice(0, 8)}</span>
        <span className="ml-2 text-xs text-muted">
          {run.status} · {run.model} · {formatDateTime(run.createdAt)} ·{' '}
          {formatCostMicro(run.costMicroDollars)} · {run.latencyMs}ms ·{' '}
          {run.tokensIn + run.tokensOut} tokens
        </span>
      </summary>
      <div className="border-t border-line p-3">
        <p className="mb-3 text-sm">{decisionSummary(run.decision)}</p>
        {run.decision && typeof run.decision === 'object' ? (
          <details className="mb-3">
            <summary className="cursor-pointer text-xs text-accent">Decision JSON</summary>
            <pre className="mt-1 overflow-x-auto rounded bg-bg p-2 text-xs">
              {JSON.stringify(run.decision, null, 2)}
            </pre>
          </details>
        ) : null}
        {toolCalls.length === 0 ? (
          <p className="text-xs text-muted">No tool calls recorded.</p>
        ) : (
          <ol className="space-y-2">
            {toolCalls.map((call, index) => (
              <li key={call.id} className="rounded border border-line p-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-mono">{index + 1}. {call.tool}</span>
                  <Badge tone={call.status === 'success' ? 'green' : 'red'}>{call.status}</Badge>
                  <span className="text-muted">{call.durationMs}ms</span>
                </div>
                <details className="mt-1">
                  <summary className="cursor-pointer text-accent">input / output</summary>
                  <pre className="mt-1 overflow-x-auto rounded bg-bg p-2">
                    {JSON.stringify({ input: call.input, output: call.output }, null, 2)}
                  </pre>
                </details>
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  );
}

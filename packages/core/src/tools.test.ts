import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createToolRegistry,
  defineTool,
  ToolExecutionError,
  type ToolAuditRecord,
  type ToolCallContext,
  type ToolHandlerContext,
} from './tools.ts';

interface Transaction {
  tenantId: string;
}

const tenantId = 'c5b61b60-5f33-40a8-a20a-41922ba88b5d';
const context: ToolCallContext = {
  tenantId,
  actor: 'agent',
  allowedTools: ['echo', 'fails', 'bad_output', 'retryable_failure'],
};

function createRuntime() {
  const audits: ToolAuditRecord[] = [];
  const runtime = {
    async withTenant<T>(currentTenantId: string, callback: (transaction: Transaction) => Promise<T>) {
      return callback({ tenantId: currentTenantId });
    },
    async appendAudit(_transaction: Transaction, record: ToolAuditRecord) {
      audits.push(record);
    },
  };
  return { runtime, audits };
}

const echoInput = z.object({ message: z.string() }).strict();
const echoOutput = z.object({ message: z.string() }).strict();

const echoTool = defineTool({
  name: 'echo',
  description: 'Returns a message.',
  input: echoInput,
  output: echoOutput,
  risk: 'read',
  async handler(
    toolContext: ToolHandlerContext<Transaction>,
    input,
  ) {
    expect(toolContext.transaction.tenantId).toBe(tenantId);
    return { message: input.message };
  },
});

const failingTool = defineTool({
  name: 'fails',
  description: 'Throws an internal error.',
  input: z.object({}).strict(),
  output: z.object({}).strict(),
  risk: 'write',
  async handler() {
    throw new Error('private stack detail');
  },
});

const retryableFailureTool = defineTool({
  name: 'retryable_failure',
  description: 'Reports a sanitized exhausted retry count.',
  input: z.object({}).strict(),
  output: z.object({}).strict(),
  risk: 'read',
  async handler() {
    throw new ToolExecutionError(
      'model_unavailable',
      'Gemini request failed after 3 attempts (server, last status 503).',
      3,
      503,
    );
  },
});

const invalidOutputTool = defineTool({
  name: 'bad_output',
  description: 'Returns output that does not match its contract.',
  input: z.object({}).strict(),
  output: z.object({ ok: z.boolean() }).strict(),
  risk: 'read',
  async handler() {
    return { ok: true };
  },
});

describe('tool registry', () => {
  it('validates input and output and records the input hash', async () => {
    const { runtime, audits } = createRuntime();
    const registry = createToolRegistry([echoTool], runtime);
    const input = { message: 'hello' };

    await expect(registry.call(context, 'echo', input)).resolves.toEqual({
      status: 'success',
      data: input,
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      tenantId,
      actor: 'agent',
      tool: 'echo',
      inputHash: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
      status: 'success',
      reason: null,
    });
  });

  it('denies tools outside allowedTools and audits the denial', async () => {
    const { runtime, audits } = createRuntime();
    const registry = createToolRegistry([echoTool], runtime);

    await expect(
      registry.call({ ...context, allowedTools: [] }, 'echo', { message: 'hello' }),
    ).resolves.toMatchObject({
      status: 'failure',
      error: { code: 'tool_not_allowed' },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ tool: 'echo', status: 'failure', reason: 'tool_not_allowed' });
  });

  it('audits invalid input without calling the handler', async () => {
    const { runtime, audits } = createRuntime();
    const registry = createToolRegistry([echoTool], runtime);

    await expect(registry.call(context, 'echo', { message: 4 })).resolves.toMatchObject({
      status: 'failure',
      error: { code: 'invalid_input' },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.status).toBe('failure');
  });

  it('audits handler errors without exposing stack details', async () => {
    const { runtime, audits } = createRuntime();
    const registry = createToolRegistry([failingTool], runtime);

    const result = await registry.call(context, 'fails', {});
    expect(result).toEqual({
      status: 'failure',
      error: { code: 'internal_error', message: 'Tool execution failed.' },
    });
    expect(JSON.stringify(result)).not.toContain('private stack detail');
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ status: 'failure', reason: 'internal_error' });
  });

  it('preserves bounded retry-attempt metadata on execution failures', async () => {
    const { runtime } = createRuntime();
    const registry = createToolRegistry([retryableFailureTool], runtime);

    await expect(registry.call(context, 'retryable_failure', {})).resolves.toEqual({
      status: 'failure',
      error: {
        code: 'model_unavailable',
        message: 'Gemini request failed after 3 attempts (server, last status 503).',
        retryAttempts: 3,
        lastStatus: 503,
      },
    });
  });

  it('rolls back a failed handler before appending its audit record', async () => {
    const { runtime, audits } = createRuntime();
    const events: string[] = [];
    const registry = createToolRegistry([failingTool], {
      ...runtime,
      async withSavepoint<T>(_transaction: Transaction, callback: () => Promise<T>) {
        events.push('savepoint');
        try {
          return await callback();
        } catch (error: unknown) {
          events.push('rollback');
          throw error;
        }
      },
      async appendAudit(transaction: Transaction, record: ToolAuditRecord) {
        events.push('audit');
        await runtime.appendAudit(transaction, record);
      },
    });

    await registry.call(context, 'fails', {});

    expect(events).toEqual(['savepoint', 'rollback', 'audit']);
    expect(audits).toHaveLength(1);
  });

  it('validates tool outputs against the declared output schema', () => {
    expect(invalidOutputTool.parseOutput({ secret: 'not valid output' })).toEqual({
      success: false,
    });
  });

  it('audits unknown tool names and exposes only registered metadata', async () => {
    const { runtime, audits } = createRuntime();
    const registry = createToolRegistry([echoTool], runtime);

    await expect(
      registry.call({ ...context, allowedTools: [...context.allowedTools, 'missing'] }, 'missing', {}),
    ).resolves.toMatchObject({
      status: 'failure',
      error: { code: 'tool_not_found' },
    });
    expect(registry.list()).toEqual([
      {
        name: 'echo',
        description: 'Returns a message.',
        risk: 'read',
        inputSchema: echoInput,
        outputSchema: echoOutput,
      },
    ]);
    expect(audits).toHaveLength(1);
  });
});

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { TenantIdSchema } from './schemas.ts';

export const ToolActorSchema = z.enum(['agent', 'human', 'mcp', 'system']);
export type ToolActor = z.infer<typeof ToolActorSchema>;

export const ToolRiskSchema = z.enum(['read', 'write']);
export type ToolRisk = z.infer<typeof ToolRiskSchema>;

export const ToolCallContextSchema = z.object({
  tenantId: TenantIdSchema,
  actor: ToolActorSchema,
  allowedTools: z.array(z.string().min(1)),
  keyPrefix: z.string().min(1).max(64).optional(),
});
export type ToolCallContext = z.infer<typeof ToolCallContextSchema>;

export interface ToolHandlerContext<TTransaction> {
  tenantId: string;
  actor: ToolActor;
  transaction: TTransaction;
  inputHash: string;
}

export interface ToolAuditRecord {
  tenantId: string;
  actor: ToolActor;
  tool: string;
  inputHash: string;
  status: 'success' | 'failure';
  reason: string | null;
  keyPrefix?: string;
}

export interface ToolRegistryRuntime<TTransaction> {
  withTenant<T>(
    tenantId: string,
    callback: (transaction: TTransaction) => Promise<T>,
  ): Promise<T>;
  appendAudit(
    transaction: TTransaction,
    record: ToolAuditRecord,
  ): Promise<void>;
  withSavepoint?<T>(
    transaction: TTransaction,
    callback: () => Promise<T>,
  ): Promise<T>;
}

interface ParseResult {
  success: boolean;
  data?: unknown;
}

export interface ToolDefinition<TTransaction> {
  name: string;
  description: string;
  risk: ToolRisk;
  inputSchema: z.ZodTypeAny;
  outputSchema: z.ZodTypeAny;
  parseInput(input: unknown): ParseResult;
  parseOutput(output: unknown): ParseResult;
  execute(context: ToolHandlerContext<TTransaction>, input: unknown): Promise<unknown>;
}

export interface DefineToolOptions<
  TTransaction,
  TInput extends z.ZodType,
  TOutput extends z.ZodType,
> {
  name: string;
  description: string;
  input: TInput;
  output: TOutput;
  risk: ToolRisk;
  handler(
    context: ToolHandlerContext<TTransaction>,
    input: z.output<TInput>,
  ): Promise<z.output<TOutput>>;
}

export function defineTool<
  TTransaction,
  TInput extends z.ZodType,
  TOutput extends z.ZodType,
>(options: DefineToolOptions<TTransaction, TInput, TOutput>): ToolDefinition<TTransaction> {
  return {
    name: z.string().min(1).parse(options.name),
    description: z.string().min(1).parse(options.description),
    risk: ToolRiskSchema.parse(options.risk),
    inputSchema: options.input,
    outputSchema: options.output,
    parseInput(input) {
      const parsed = options.input.safeParse(input);
      return parsed.success ? { success: true, data: parsed.data } : { success: false };
    },
    parseOutput(output) {
      const parsed = options.output.safeParse(output);
      return parsed.success ? { success: true, data: parsed.data } : { success: false };
    },
    execute(context, input) {
      return options.handler(context, options.input.parse(input));
    },
  };
}

export class ToolExecutionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryAttempts?: number,
    readonly lastStatus?: number | null,
  ) {
    super(message);
    this.name = 'ToolExecutionError';
    if (retryAttempts !== undefined) {
      z.number().int().positive().max(3).parse(retryAttempts);
    }
  }
}

export interface ToolCallSuccess {
  status: 'success';
  data: unknown;
}

export interface ToolCallFailure {
  status: 'failure';
  error: {
    code: string;
    message: string;
    retryAttempts?: number;
    lastStatus?: number | null;
  };
}

export type ToolCallResult = ToolCallSuccess | ToolCallFailure;

export interface PublicToolInfo {
  name: string;
  description: string;
  risk: ToolRisk;
  inputSchema: z.ZodTypeAny;
  outputSchema: z.ZodTypeAny;
}

export interface ToolRegistry {
  call(context: ToolCallContext, name: string, input: unknown): Promise<ToolCallResult>;
  list(): readonly PublicToolInfo[];
}

function hashInput(input: unknown): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(input) ?? 'undefined';
  } catch {
    serialized = '[unserializable input]';
  }
  return createHash('sha256').update(serialized).digest('hex');
}

function failure(code: string, message: string): ToolCallFailure {
  return { status: 'failure', error: { code, message } };
}

function mapExecutionError(error: unknown): ToolCallFailure {
  if (error instanceof ToolExecutionError) {
    const mapped = failure(error.code, error.message);
    return error.retryAttempts === undefined
      ? mapped
      : {
        ...mapped,
        error: {
          ...mapped.error,
          retryAttempts: error.retryAttempts,
          ...(error.lastStatus === undefined ? {} : { lastStatus: error.lastStatus }),
        },
      };
  }
  return failure('internal_error', 'Tool execution failed.');
}

class InvalidToolOutputError extends Error {}

export function createToolRegistry<TTransaction>(
  definitions: readonly ToolDefinition<TTransaction>[],
  runtime: ToolRegistryRuntime<TTransaction>,
): ToolRegistry {
  const tools = new Map<string, ToolDefinition<TTransaction>>();
  for (const definition of definitions) {
    if (tools.has(definition.name)) {
      throw new Error(`Duplicate tool name: ${definition.name}`);
    }
    tools.set(definition.name, definition);
  }

  const publicTools: PublicToolInfo[] = definitions.map(
    ({ name, description, risk, inputSchema, outputSchema }) => ({
      name,
      description,
      risk,
      inputSchema,
      outputSchema,
    }),
  );

  return {
    list: () => publicTools,
    async call(rawContext, rawName, input) {
      const contextResult = ToolCallContextSchema.safeParse(rawContext);
      if (!contextResult.success) {
        return failure('invalid_context', 'Tool call context is invalid.');
      }

      const context = contextResult.data;
      const name = typeof rawName === 'string' && rawName.length > 0
        ? rawName
        : 'unknown_tool';
      const inputHash = hashInput(input);

      try {
        return await runtime.withTenant(context.tenantId, async transaction => {
          let result: ToolCallResult;
          let auditReason: string | null = null;
          const definition = tools.get(name);

          if (!context.allowedTools.includes(name)) {
            result = failure('tool_not_allowed', 'This tool is not allowed for the current caller.');
            auditReason = result.error.code;
          } else if (!definition) {
            result = failure('tool_not_found', 'The requested tool does not exist.');
            auditReason = result.error.code;
          } else {
            const parsedInput = definition.parseInput(input);
            if (!parsedInput.success) {
              result = failure('invalid_input', 'Tool input did not match its schema.');
              auditReason = result.error.code;
            } else {
              const executeTool = async (): Promise<ToolCallSuccess> => {
                const output = await definition.execute(
                  { ...context, transaction, inputHash },
                  parsedInput.data,
                );
                const parsedOutput = definition.parseOutput(output);
                if (!parsedOutput.success) {
                  throw new InvalidToolOutputError();
                }
                return { status: 'success', data: parsedOutput.data };
              };
              try {
                result = runtime.withSavepoint
                  ? await runtime.withSavepoint(transaction, executeTool)
                  : await executeTool();
              } catch (error: unknown) {
                if (error instanceof InvalidToolOutputError) {
                  result = failure('invalid_output', 'Tool output did not match its schema.');
                } else {
                  result = mapExecutionError(error);
                }
                auditReason = result.error.code;
              }
            }
          }

          await runtime.appendAudit(transaction, {
            tenantId: context.tenantId,
            actor: context.actor,
            tool: name,
            inputHash,
            status: result.status === 'success' ? 'success' : 'failure',
            reason: auditReason,
            keyPrefix: context.keyPrefix,
          });
          return result;
        });
      } catch {
        return failure(
          'tool_runtime_error',
          'Tenant transaction or audit write failed; the tool call was not completed.',
        );
      }
    },
  };
}

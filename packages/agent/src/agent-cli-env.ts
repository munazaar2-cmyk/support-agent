import { z } from 'zod';

const DatabaseConfigSchema = z.object({
  DATABASE_URL: z.string().url(),
}).strict();

const LiveConfigSchema = z.object({
  DATABASE_URL: z.string().url(),
  GEMINI_API_KEY: z.string().trim().min(1),
  GEMINI_MODEL: z.string().trim().min(1),
  GEMINI_EMBEDDING_MODEL: z.string().trim().min(1),
}).strict();

interface AgentCliEnvSource {
  DATABASE_URL?: unknown;
  GEMINI_API_KEY?: unknown;
  GEMINI_MODEL?: unknown;
  GEMINI_EMBEDDING_MODEL?: unknown;
}

export type AgentCliConfig =
  | { live: false; DATABASE_URL: string }
  | {
    live: true;
    DATABASE_URL: string;
    GEMINI_API_KEY: string;
    GEMINI_MODEL: string;
    GEMINI_EMBEDDING_MODEL: string;
  };

function parseSelectedEnvironment<T>(
  schema: z.ZodType<T>,
  selected: Record<string, unknown>,
): T {
  const result = schema.safeParse(selected);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map(issue => issue.path[0]))]
      .filter((name): name is string => typeof name === 'string');
    throw new Error(`Invalid or missing environment variable(s): ${names.join(', ')}`);
  }
  return result.data;
}

export function parseAgentCliEnv<T extends AgentCliEnvSource>(
  source: T,
  live: boolean,
): AgentCliConfig {
  if (!live) {
    const config = parseSelectedEnvironment(DatabaseConfigSchema, {
      DATABASE_URL: source.DATABASE_URL,
    });
    return { ...config, live: false };
  }
  const config = parseSelectedEnvironment(LiveConfigSchema, {
    DATABASE_URL: source.DATABASE_URL,
    GEMINI_API_KEY: source.GEMINI_API_KEY,
    GEMINI_MODEL: source.GEMINI_MODEL,
    GEMINI_EMBEDDING_MODEL: source.GEMINI_EMBEDDING_MODEL,
  });
  return { ...config, live: true };
}

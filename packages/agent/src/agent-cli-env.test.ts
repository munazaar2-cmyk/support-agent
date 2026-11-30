import { describe, expect, it } from 'vitest';
import { parseAgentCliEnv } from './agent-cli-env.ts';

describe('agent CLI environment', () => {
  it('ignores environment variables the CLI does not use', () => {
    expect(parseAgentCliEnv({
      DATABASE_URL: 'postgresql://localhost:5432/support_agent_dev',
      NODE_ENV: 'development',
      PORT: '3000',
      SUPABASE_URL: 'https://example.supabase.co',
    }, false)).toEqual({
      DATABASE_URL: 'postgresql://localhost:5432/support_agent_dev',
      live: false,
    });
  });

  it('reports a missing live model by variable name only', () => {
    let message = '';
    try {
      parseAgentCliEnv({
        DATABASE_URL: 'postgresql://localhost:5432/support_agent_dev',
        GEMINI_API_KEY: 'test-key-not-a-secret',
        GEMINI_MODEL: '',
        GEMINI_EMBEDDING_MODEL: 'test-embedding-model',
      }, true);
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : '';
    }

    expect(message).toBe('Invalid or missing environment variable(s): GEMINI_MODEL');
    expect(message).not.toContain('test-key-not-a-secret');
  });

  it('does not require Gemini configuration when using the fake client', () => {
    expect(parseAgentCliEnv({
      DATABASE_URL: 'postgresql://localhost:5432/support_agent_dev',
      GEMINI_API_KEY: '',
      GEMINI_MODEL: '',
      GEMINI_EMBEDDING_MODEL: '',
    }, false)).toEqual({
      DATABASE_URL: 'postgresql://localhost:5432/support_agent_dev',
      live: false,
    });
  });
});

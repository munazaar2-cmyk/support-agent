import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AgentDecisionResponseJsonSchema } from './model-client.ts';

describe('Gemini structured decision schema', () => {
  it('is generated from the strict decision schema for JSON responses', () => {
    const schema = z.record(z.string(), z.unknown())
      .parse(AgentDecisionResponseJsonSchema);
    const properties = z.record(z.string(), z.unknown()).parse(schema.properties);
    const kind = z.record(z.string(), z.unknown()).parse(properties.kind);

    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    expect(schema).not.toHaveProperty('$schema');
    expect(kind.enum).toEqual([
      'answer',
      'propose_action',
      'handoff',
      'needs_clarification',
    ]);
  });
});

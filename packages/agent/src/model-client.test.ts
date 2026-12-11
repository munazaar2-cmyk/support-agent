import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ApiError,
  GenerateContentResponse,
} from '@google/genai';
import type { GoogleGenAI, Part } from '@google/genai';
import {
  AgentDecisionResponseJsonSchema,
  GeminiModelClient,
} from './model-client.ts';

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

describe('GeminiModelClient retries', () => {
  it('replays the same request and thought-signature parts after a transient failure', async () => {
    const signedPart: Part = {
      functionCall: { name: 'search_docs', args: { query: 'billing' } },
      thoughtSignature: 'preserve-this-signature',
    };
    const capturedRequests: Parameters<
      GoogleGenAI['models']['generateContent']
    >[0][] = [];
    let calls = 0;
    const client = new GeminiModelClient('fake-key', 'fake-model', {
      retry: {
        sleep: async () => undefined,
        random: () => 0.5,
      },
      generateContent: async request => {
        capturedRequests.push(request);
        calls += 1;
        if (calls === 1) {
          throw new ApiError({ message: 'temporary failure', status: 503 });
        }
        const response = new GenerateContentResponse();
        response.candidates = [{
          content: { role: 'model', parts: [signedPart] },
        }];
        response.usageMetadata = {
          promptTokenCount: 7,
          candidatesTokenCount: 2,
        };
        return response;
      },
    });

    const response = await client.generate({
      allowTools: true,
      messages: [
        { role: 'user', parts: [{ type: 'text', text: 'Find billing help.' }] },
        {
          role: 'model',
          parts: [{ type: 'function_call', name: 'search_docs', args: { query: 'billing' } }],
          originalParts: [signedPart],
        },
        { role: 'user', parts: [{ type: 'text', text: 'Results found.' }] },
      ],
    });

    expect(calls).toBe(2);
    expect(capturedRequests[0]).toBe(capturedRequests[1]);
    const capturedContents = capturedRequests[1]?.contents;
    if (!Array.isArray(capturedContents)) {
      throw new Error('Expected the request contents to be an array.');
    }
    const modelContent = capturedContents[1];
    if (typeof modelContent !== 'object' || modelContent === null || !('parts' in modelContent)) {
      throw new Error('Expected the model history entry to contain parts.');
    }
    expect(modelContent.parts?.[0]).toBe(signedPart);
    expect(capturedContents).toEqual([
      { role: 'user', parts: [{ text: 'Find billing help.' }] },
      { role: 'model', parts: [signedPart] },
      { role: 'user', parts: [{ text: 'Results found.' }] },
    ]);
    expect(response.originalParts).toEqual([signedPart]);
    expect(response.requestAttempts).toBe(2);
    expect(response.inputTokens).toBe(7);
    expect(response.outputTokens).toBe(2);
  });
});

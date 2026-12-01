import { z } from 'zod';
import { TicketTagSchema } from '@support-agent/core';

export const CitationSchema = z.object({
  title: z.string().min(1).max(500),
  url: z.string().min(1).max(2000),
  heading: z.string().max(1000),
}).strict();

export const AgentDecisionSchema = z.object({
  kind: z.enum(['answer', 'propose_action', 'handoff', 'needs_clarification']),
  reply: z.string().min(1).max(10000),
  confidence: z.number().min(0).max(1),
  citations: z.array(CitationSchema).max(20),
  tag: TicketTagSchema,
  reason: z.string().min(1).max(2000),
}).strict();

export type AgentDecision = z.infer<typeof AgentDecisionSchema>;

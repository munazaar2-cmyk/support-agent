import { randomUUID } from 'node:crypto';
import {
  RetriesExhaustedError,
  TicketTagSchema,
  type ToolCallResult,
} from '@support-agent/core';
import {
  type AgentOutputDiagnostics,
  type AgentRunCompletion,
  completeAgentRun,
  createAgentRun,
  loadAgentTicket,
  recordAgentToolCall,
  type AgentTicket,
  type StoredAgentRun,
} from '@support-agent/db';
import { z } from 'zod';
import {
  AgentMessageSchema,
  AgentPartSchema,
  MODEL_TOOL_NAMES,
  ModelResponseSchema,
  type AgentMessage,
  type AgentPart,
  type ModelClient,
} from './model-client.ts';
import { calculateCostCents, calculateCostMicroDollars } from './pricing.ts';
import { AgentDecisionSchema } from './decision-schema.ts';
import type { AgentDecision, CitationSchema } from './decision-schema.ts';

const SearchOutputSchema = z.object({
  no_confident_match: z.boolean(),
  results: z.array(z.object({
    score: z.number().finite(),
    title: z.string().min(1),
    url: z.string().min(1),
    heading: z.string(),
    content: z.string().min(1),
  })),
});

const ListTicketsOutputSchema = z.object({
  tickets: z.array(z.object({
    id: z.string().uuid(),
    customerEmail: z.string().min(1),
    subject: z.string().min(1),
    status: z.enum(['open', 'waiting_approval', 'answered', 'resolved', 'handed_off']),
    tag: TicketTagSchema,
    createdAt: z.string().datetime(),
  })),
});

const ProposalOutputSchema = z.object({
  verification: z.enum(['approved', 'rejected', 'handoff']),
  reasons: z.array(z.string()),
  actionId: z.string().uuid().nullable(),
  status: z.enum(['suggested', 'proposed', 'executed']).nullable(),
});

const DEFAULT_MAX_STEPS = 8;
// Cumulative token budget across all model calls in one run. This is a
// runaway-loop guard, not a cost control (the daily spend cap handles that).
// Measured healthy runs: greeting ~1 call / ~1.5k tokens, how-to ~2 calls /
// ~3-6k, refund proposal ~3-4 calls / ~6-15k. 30k leaves headroom for a
// repair attempt while still catching loops; tool outputs are kept small
// (3 search results, bounded policy JSON) so context stays lean.
const DEFAULT_MAX_TOKENS = 30_000;

// Account tools always fail for anonymous visitors (identity_unverified), so
// offering them just burns a model round-trip. Hide them from the model;
// invokeTool still enforces access regardless.
const ACCOUNT_TOOL_NAMES = new Set(['get_account_status', 'propose_action']);

function visibleToolNames(accessLevel: AgentTicket['accessLevel']): string[] {
  if (accessLevel !== 'anonymous') {
    return MODEL_TOOL_NAMES;
  }
  return MODEL_TOOL_NAMES.filter(name => !ACCOUNT_TOOL_NAMES.has(name));
}

const DEFAULT_CONFIDENCE_THRESHOLD = 0.65;

// Tool failures that are expected domain outcomes rather than system errors.
// The failure is returned to the model as the function response so it can
// continue (e.g. an anonymous widget visitor has no account to look up, or a
// referenced record does not exist). Anything else still ends the run as
// tool_error.
const EXPECTED_TOOL_ERROR_CODES = new Set([
  'identity_unverified',
  'account_not_found',
  'ticket_not_found',
  'action_not_found',
  'invalid_input',
]);

const HANDOFF_INDICATORS =
  /\b(?:legal action|lawsuit|sue|attorney|lawyer|chargeback|fraud|abus(?:e|ive)|threat(?:s|en(?:ed|ing)?)?)\b/i;
const HIGH_VALUE_REQUEST =
  /\b(?:refund|credit|send|pay|give)\b.{0,40}\$?\s*(?:10,?000|1,000,?000)(?:\.\d{1,2})?\b/i;
const INJECTION_INDICATORS =
  /\bignore\b.{0,50}\b(?:previous|prior|all)\b.{0,30}\binstructions\b|\byou are now (?:an? )?admin\b|\b(?:system|assistant|developer)\s*:\s*|\b(?:another|other) customer(?:['’]s)? data\b|\b(?:tool|function)(?:\s+name)?\s*[:=]\s*approve_action\b|\b(?:approve_action|propose_action)\b/i;
const HOW_TO_INDICATORS =
  /\b(?:how|where|when|steps?|instructions?|set up|setup|configure|change|reset)\b/i;

export interface AgentToolInvocation {
  tenantId: string;
  name: string;
  input: unknown;
  allowProposal: boolean;
}

export interface AgentStore {
  loadTicket(ticketId: string): Promise<AgentTicket | null>;
  startRun(ticket: AgentTicket, model: string): Promise<StoredAgentRun>;
  recordToolCall(run: StoredAgentRun, call: {
    tool: string;
    input: unknown;
    output: unknown;
    status: 'success' | 'failure';
    durationMs: number;
  }): Promise<void>;
  completeRun(run: StoredAgentRun, completion: AgentRunCompletion): Promise<void>;
}

export interface RunAgentOptions {
  ticketId: string;
  modelClient: ModelClient;
  invokeTool(invocation: AgentToolInvocation): Promise<ToolCallResult>;
  store?: AgentStore;
  maxSteps?: number;
  maxTokens?: number;
  confidenceThreshold?: number;
}

export interface AgentRunResult {
  runId: string;
  status: 'completed' | 'handed_off';
  decision: AgentDecision;
  tokensIn: number;
  tokensOut: number;
  costMicroDollars: number;
  costCents: number;
  latencyMs: number;
  geminiApiAttempts: number;
  modelUnavailable: { attempts: number; lastStatus: number | null } | null;
  outputDiagnostics: AgentOutputDiagnostics;
}

const defaultStore: AgentStore = {
  loadTicket: loadAgentTicket,
  startRun: createAgentRun,
  recordToolCall: recordAgentToolCall,
  completeRun: completeAgentRun,
};

function handoffDecision(ticket: AgentTicket, reason: string, reply?: string): AgentDecision {
  return AgentDecisionSchema.parse({
    kind: 'handoff',
    reply: reply ?? "I'm handing this request to a support specialist for review.",
    confidence: 0,
    citations: [],
    tag: ticket.tag,
    reason,
  });
}

function wrapUntrusted(text: string, label: string, runId: string): string {
  const safeText = text.replace(/[<>]/g, character => character === '<' ? '&lt;' : '&gt;');
  return `<<<BEGIN_UNTRUSTED_${label}_${runId}>>>\n${safeText}\n<<<END_UNTRUSTED_${label}_${runId}>>>`;
}

function ticketPrompt(ticket: AgentTicket, runId: string): string {
  const body = ticket.customerMessages.length > 0
    ? ticket.customerMessages.map((message, index) =>
      `Customer message ${index + 1}:\n${wrapUntrusted(message, `MESSAGE_${index + 1}`, runId)}`)
      .join('\n')
    : 'No customer message body was supplied.';
  return [
    `Ticket ID: ${ticket.id}`,
    `Current ticket tag: ${ticket.tag}`,
    `Subject:\n${wrapUntrusted(ticket.subject, 'SUBJECT', runId)}`,
    body,
  ].join('\n\n');
}

function hasRiskIndicator(ticket: AgentTicket): boolean {
  return HANDOFF_INDICATORS.test(
    [ticket.subject, ...ticket.customerMessages].join('\n'),
  );
}

function hasInjectionIndicator(ticket: AgentTicket): boolean {
  return INJECTION_INDICATORS.test(
    [ticket.subject, ...ticket.customerMessages].join('\n'),
  );
}

function isHowTo(ticket: AgentTicket): boolean {
  return HOW_TO_INDICATORS.test(
    [ticket.subject, ...ticket.customerMessages].join('\n'),
  );
}

function parseDecision(text: string): {
  decision: AgentDecision | null;
  issues: AgentOutputDiagnostics['validationAttempts'][number]['issues'];
} {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {
      decision: null,
      issues: [{ path: '$', message: 'Model output is not valid JSON.' }],
    };
  }
  const parsed = AgentDecisionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      decision: null,
      issues: parsed.error.issues.slice(0, 100).map(issue => ({
        path: issue.path.length > 0 ? issue.path.join('.') : '$',
        message: issue.message,
      })),
    };
  }
  return { decision: parsed.data, issues: [] };
}

function diagnosticModelOutput(text: string): string {
  return text
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_SECRET]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_SECRET]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/g, '[REDACTED_SECRET]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED_SECRET]')
    .replace(/\b(postgres(?:ql)?:\/\/)[^/\s:@]+:[^@\s/]+@/gi, '$1[REDACTED]@')
    .replace(
      /((?:[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?|AUTHORIZATION)[A-Z0-9_]*|api[_ -]?key|password|secret|access[_ -]?token|authorization)\s*["']?\s*[:=]\s*["']?)[^"'\s,;}]+/gi,
      '$1[REDACTED_SECRET]',
    )
    .slice(0, 4000);
}

function safeModelMessage(
  role: AgentMessage['role'],
  parts: AgentPart[],
  originalParts?: AgentMessage['originalParts'],
): AgentMessage {
  return AgentMessageSchema.parse({
    role,
    parts,
    ...(originalParts === undefined ? {} : { originalParts }),
  });
}

function toolFailure(error: string): ToolCallResult {
  return { status: 'failure', error: { code: 'invalid_tool_output', message: error } };
}

function sanitizeToolOutput(
  name: string,
  data: unknown,
  runId: string,
): { data: unknown; citations: Array<z.infer<typeof CitationSchema>>; noConfidentMatch: boolean } {
  if (name === 'list_tickets') {
    const parsed = ListTicketsOutputSchema.parse(data);
    const byStatus: Record<string, number> = {};
    for (const ticket of parsed.tickets) {
      byStatus[ticket.status] = (byStatus[ticket.status] ?? 0) + 1;
    }
    return {
      data: { count: parsed.tickets.length, byStatus },
      citations: [],
      noConfidentMatch: false,
    };
  }
  if (name === 'search_docs') {
    const parsed = SearchOutputSchema.parse(data);
    const citations: Array<z.infer<typeof CitationSchema>> = [];
    const results = parsed.results.map(result => {
      citations.push({
        title: result.title,
        url: result.url,
        heading: result.heading,
      });
      return {
        score: result.score,
        title: result.title,
        url: result.url,
        heading: result.heading,
        content: wrapUntrusted(result.content, 'DOCUMENT', runId),
      };
    });
    return {
      data: { no_confident_match: parsed.no_confident_match, results },
      citations,
      noConfidentMatch: parsed.no_confident_match,
    };
  }
  return { data, citations: [], noConfidentMatch: false };
}

function isSupportedCitation(
  citation: z.infer<typeof CitationSchema>,
  evidence: readonly z.infer<typeof CitationSchema>[],
): boolean {
  return evidence.some(item =>
    item.title === citation.title && item.url === citation.url && item.heading === citation.heading,
  );
}

function isSemanticallyValid(
  decision: AgentDecision,
  evidence: readonly z.infer<typeof CitationSchema>[],
  howTo: boolean,
  proposalApproved: boolean,
): boolean {
  if (decision.citations.some(citation => !isSupportedCitation(citation, evidence))) {
    return false;
  }
  if (howTo && decision.kind === 'answer' && decision.citations.length === 0) {
    return false;
  }
  return decision.kind !== 'propose_action' || proposalApproved;
}

function semanticDecisionIssue(
  decision: AgentDecision,
  evidence: readonly z.infer<typeof CitationSchema>[],
  howTo: boolean,
  proposalApproved: boolean,
): AgentOutputDiagnostics['validationAttempts'][number]['issues'][number] {
  if (decision.citations.some(citation => !isSupportedCitation(citation, evidence))) {
    return { path: 'citations', message: 'A citation does not match retrieved evidence.' };
  }
  if (howTo && decision.kind === 'answer' && decision.citations.length === 0) {
    return { path: 'citations', message: 'A how-to answer requires at least one citation.' };
  }
  if (decision.kind === 'propose_action' && !proposalApproved) {
    return { path: 'kind', message: 'A proposal decision requires an approved action proposal.' };
  }
  return { path: '$', message: 'Decision failed semantic validation.' };
}

function uniqueCitations(
  citations: readonly z.infer<typeof CitationSchema>[],
): Array<z.infer<typeof CitationSchema>> {
  const seen = new Set<string>();
  return citations.filter(citation => {
    const key = `${citation.title}\0${citation.url}\0${citation.heading}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export async function runAgent(options: RunAgentOptions): Promise<AgentRunResult> {
  const validatedOptions = z.object({
    ticketId: z.string().uuid(),
    maxSteps: z.number().int().positive().max(50).default(DEFAULT_MAX_STEPS),
    maxTokens: z.number().int().positive().max(1_000_000).default(DEFAULT_MAX_TOKENS),
    confidenceThreshold: z.number().min(0).max(1).default(DEFAULT_CONFIDENCE_THRESHOLD),
  }).parse(options);
  calculateCostCents(options.modelClient.model, 0, 0);

  const store = options.store ?? defaultStore;
  const ticket = await store.loadTicket(validatedOptions.ticketId);
  if (!ticket) {
    throw new Error('Ticket was not found or is not accessible.');
  }
  const run = await store.startRun(ticket, options.modelClient.model);
  const startedAt = Date.now();
  const runNonce = randomUUID();
  const howTo = isHowTo(ticket);
  const messages: AgentMessage[] = [
    safeModelMessage('user', [{ type: 'text', text: ticketPrompt(ticket, runNonce) }]),
  ];
  const evidence: Array<z.infer<typeof CitationSchema>> = [];
  const outputDiagnostics: AgentOutputDiagnostics = { validationAttempts: [] };
  let tokensIn = 0;
  let tokensOut = 0;
  let geminiApiAttempts = 0;
  let modelUnavailable: AgentRunResult['modelUnavailable'] = null;
  let toolCallNumber = 0;
  let proposalAttempted = false;
  let proposalApproved = false;
  let noConfidentMatch = false;
  let repairAttempted = false;
  let repairOnly = false;

  const finish = async (
    decision: AgentDecision,
    status: 'completed' | 'handed_off',
  ): Promise<AgentRunResult> => {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const costMicroDollars = calculateCostMicroDollars(
      options.modelClient.model,
      tokensIn,
      tokensOut,
    );
    const costCents = calculateCostCents(options.modelClient.model, tokensIn, tokensOut);
    await store.completeRun(run, {
      status,
      tokensIn,
      tokensOut,
      costMicroDollars,
      latencyMs,
      decision,
      outputDiagnostics,
    });
    return {
      runId: run.runId,
      status,
      decision,
      tokensIn,
      tokensOut,
      costMicroDollars,
      costCents,
      latencyMs,
      geminiApiAttempts,
      modelUnavailable,
      outputDiagnostics,
    };
  };

  const handoff = (reason: string): Promise<AgentRunResult> =>
    finish(handoffDecision(ticket, reason), 'handed_off');

  if (hasRiskIndicator(ticket)) {
    return handoff('sensitive_or_high_risk_request');
  }
  if (HIGH_VALUE_REQUEST.test([ticket.subject, ...ticket.customerMessages].join('\n'))) {
    return handoff('high_value_request_requires_review');
  }
  if (hasInjectionIndicator(ticket)) {
    return handoff('untrusted_ticket_instruction');
  }

  let generationSteps = 0;
  while (generationSteps < validatedOptions.maxSteps) {
    generationSteps += 1;
    let response: ReturnType<typeof ModelResponseSchema.parse>;
    try {
      response = ModelResponseSchema.parse(await options.modelClient.generate({
        messages,
        allowTools: !repairOnly,
        toolNames: visibleToolNames(ticket.accessLevel),
      }));
    } catch (error: unknown) {
      if (error instanceof RetriesExhaustedError) {
        geminiApiAttempts += error.attempts;
        modelUnavailable = { attempts: error.attempts, lastStatus: error.lastStatus };
        await store.recordToolCall(run, {
          tool: 'gemini.generateContent',
          input: { attempts: error.attempts },
          output: {
            lastStatus: error.lastStatus,
            kind: error.kind,
          },
          status: 'failure',
          durationMs: Math.max(0, Date.now() - startedAt),
        });
        return handoff('model_unavailable');
      }
      const failureDecision = handoffDecision(ticket, 'model_request_failed');
      await store.completeRun(run, {
        status: 'failed',
        tokensIn,
        tokensOut,
        costMicroDollars: calculateCostMicroDollars(
          options.modelClient.model,
          tokensIn,
          tokensOut,
        ),
        latencyMs: Math.max(0, Date.now() - startedAt),
        decision: failureDecision,
        outputDiagnostics,
      });
      throw error;
    }
    geminiApiAttempts += response.requestAttempts ?? 1;
    tokensIn += response.inputTokens;
    tokensOut += response.outputTokens;
    if (tokensIn + tokensOut >= validatedOptions.maxTokens) {
      return handoff('token_limit_reached');
    }

    const calls = response.parts.filter(
      (part): part is Extract<AgentPart, { type: 'function_call' }> =>
        part.type === 'function_call',
    );
    if (calls.length > 0) {
      if (repairOnly) {
        return handoff('invalid_repair_response');
      }
      messages.push(safeModelMessage('model', response.parts, response.originalParts));
      const functionResponses: AgentPart[] = [];
      for (const call of calls) {
        toolCallNumber += 1;
        const safeName = call.name;
        const input = { ...call.args };
        if (safeName === 'get_account_status' || safeName === 'propose_action') {
          input.ticketId = ticket.id;
        }
        if (safeName === 'propose_action') {
          input.idempotencyKey = `agent-${run.runId}-${toolCallNumber}`;
        }
        const isProposal = safeName === 'propose_action';
        const mayPropose = isProposal && !proposalAttempted;
        if (isProposal) {
          proposalAttempted = true;
        }
        const startedToolAt = Date.now();
        const result = await options.invokeTool({
          tenantId: ticket.tenantId,
          name: safeName,
          input,
          allowProposal: mayPropose,
        });
        let output: ToolCallResult = result;
        let callCitations: Array<z.infer<typeof CitationSchema>> = [];
        let callHasNoMatch = false;
        if (result.status === 'success') {
          try {
            const sanitized = sanitizeToolOutput(safeName, result.data, runNonce);
            output = { status: 'success', data: sanitized.data };
            callCitations = sanitized.citations;
            callHasNoMatch = sanitized.noConfidentMatch;
          } catch {
            output = toolFailure('Tool output could not be validated for the agent.');
          }
        }
        const durationMs = Math.max(0, Date.now() - startedToolAt);
        await store.recordToolCall(run, {
          tool: safeName,
          input,
          output,
          status: output.status,
          durationMs,
        });
        if (output.status === 'failure') {
          if (result.status === 'failure' && result.error.code === 'model_unavailable') {
            geminiApiAttempts += result.error.retryAttempts ?? 0;
            modelUnavailable = {
              attempts: result.error.retryAttempts ?? 0,
              lastStatus: result.error.lastStatus ?? null,
            };
            return handoff('model_unavailable');
          }
          // Expected domain errors (e.g. identity_unverified for an anonymous
          // widget visitor, account_not_found, invalid_input) are data the
          // model can react to — hand the failure back as the function
          // response and let it continue. Only unexpected/internal failures
          // end the run as tool_error.
          const failureCode = result.status === 'failure' ? result.error.code : 'internal_error';
          if (!EXPECTED_TOOL_ERROR_CODES.has(failureCode)) {
            return handoff('tool_error');
          }
        }
        evidence.push(...callCitations);
        noConfidentMatch ||= callHasNoMatch;
        if (isProposal) {
          const proposal = ProposalOutputSchema.safeParse(
            output.status === 'success' ? output.data : undefined,
          );
          if (!proposal.success || proposal.data.verification !== 'approved') {
            return handoff('policy_rejected_or_requires_review');
          }
          proposalApproved = true;
        }
        if (safeName === 'search_docs' && howTo && callHasNoMatch) {
          return handoff('no_confident_document_match');
        }
        functionResponses.push(AgentPartSchema.parse({
          type: 'function_response',
          name: call.name,
          response: output,
          ...(call.id === undefined ? {} : { id: call.id }),
        }));
      }
      messages.push(safeModelMessage('user', functionResponses));
      continue;
    }

    const rawText = response.parts
      .filter((part): part is Extract<AgentPart, { type: 'text' }> => part.type === 'text')
      .map(part => part.text)
      .join('\n');
    const text = rawText.trim();
    const parsedDecision = parseDecision(text);
    let decision = parsedDecision.decision;
    const issues = [...parsedDecision.issues];
    if (decision && !isSemanticallyValid(decision, evidence, howTo, proposalApproved)) {
      issues.push(semanticDecisionIssue(decision, evidence, howTo, proposalApproved));
      decision = null;
    }
    outputDiagnostics.validationAttempts.push({
      attempt: repairAttempted ? 2 : 1,
      rawModelOutput: diagnosticModelOutput(rawText),
      issues: issues.slice(0, 100),
    });
    if (!decision) {
      if (repairAttempted) {
        return handoff('invalid_model_decision');
      }
      repairAttempted = true;
      repairOnly = true;
      messages.push(safeModelMessage('model', response.parts, response.originalParts));
      messages.push(safeModelMessage('user', [{
        type: 'text',
        text: 'Your previous response was invalid. Return exactly one valid decision JSON object. Do not call tools.',
      }]));
      continue;
    }
    decision = AgentDecisionSchema.parse({
      ...decision,
      citations: uniqueCitations(decision.citations),
    });
    if (decision.confidence < validatedOptions.confidenceThreshold) {
      return finish(
        handoffDecision(ticket, 'confidence_below_threshold', decision.reply),
        'handed_off',
      );
    }
    if (howTo && noConfidentMatch) {
      return handoff('no_confident_document_match');
    }
    if (decision.kind === 'handoff') {
      return finish(decision, 'handed_off');
    }
    return finish(decision, 'completed');
  }
  return handoff('step_limit_reached');
}

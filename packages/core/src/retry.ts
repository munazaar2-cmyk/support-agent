export type GeminiErrorKind = 'rate_limit' | 'server' | 'network' | 'client' | 'unknown';

export interface ErrorClassification {
  retryable: boolean;
  status?: number;
  retryAfterMs?: number;
  kind: GeminiErrorKind;
}

export interface RetryInfo {
  attempt: number;
  delayMs: number;
  status?: number;
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  totalBudgetMs?: number;
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
  classify?: (error: unknown) => ErrorClassification;
  onRetry?: (info: RetryInfo) => void;
}

export class RetriesExhaustedError extends Error {
  readonly attempts: number;
  readonly lastStatus: number | null;
  readonly kind: GeminiErrorKind;

  constructor(options: { attempts: number; lastStatus: number | null; kind: GeminiErrorKind }) {
    const status = options.lastStatus === null ? '' : `, last status ${options.lastStatus}`;
    super(`Gemini request failed after ${options.attempts} attempts (${options.kind}${status}).`);
    this.name = 'RetriesExhaustedError';
    this.attempts = options.attempts;
    this.lastStatus = options.lastStatus;
    this.kind = options.kind;
  }
}

// Gemini rejects manually set deadlines below 10s (INVALID_ARGUMENT 400).
export const GEMINI_REQUEST_TIMEOUT_MS = 10_000;

const RETRYABLE_SERVER_STATUSES = new Set([500, 503, 504]);
const CLIENT_ERROR_STATUSES = new Set([400, 401, 403, 404]);
const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'EAI_AGAIN',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ESOCKETTIMEDOUT',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);
const TIMEOUT_ERROR_NAMES = new Set(['AbortError', 'TimeoutError']);

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 1_000;
const DEFAULT_MAX_DELAY_MS = 8_000;
const DEFAULT_TOTAL_BUDGET_MS = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function httpStatus(error: unknown): number | undefined {
  if (isRecord(error) && typeof error.status === 'number' && Number.isInteger(error.status)) {
    return error.status;
  }
  return undefined;
}

function hasRetryableNetworkCode(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (!isRecord(current)) {
      return false;
    }
    if (typeof current.code === 'string' && RETRYABLE_NETWORK_CODES.has(current.code)) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

function isNetworkError(error: unknown): boolean {
  if (error instanceof Error && TIMEOUT_ERROR_NAMES.has(error.name)) {
    return true;
  }
  if (hasRetryableNetworkCode(error)) {
    return true;
  }
  return error instanceof Error && error.message.toLowerCase().includes('fetch failed');
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  if (!isRecord(headers)) {
    return undefined;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name && typeof value === 'string') {
      return value;
    }
  }
  return undefined;
}

function retryDelayFromMessage(message: string | undefined): number | undefined {
  if (message === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return undefined;
  }
  let found: number | undefined;
  const visit = (value: unknown, depth: number): void => {
    if (found !== undefined || depth > 5 || !isRecord(value) && !Array.isArray(value)) {
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item, depth + 1);
      }
      return;
    }
    for (const [key, entry] of Object.entries(value)) {
      if (key.toLowerCase() === 'retrydelay' && typeof entry === 'string') {
        const match = /^(\d+(?:\.\d+)?)s$/.exec(entry);
        if (match?.[1] !== undefined) {
          found = Number(match[1]) * 1000;
          return;
        }
      }
      visit(entry, depth + 1);
    }
  };
  visit(parsed, 0);
  return found;
}

function retryAfterMs(error: unknown, now: number): number | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  const response = isRecord(error.response) ? error.response : undefined;
  const headerSources = [error.headers, response?.headers];
  for (const headers of headerSources) {
    const millis = headerValue(headers, 'retry-after-ms');
    if (millis !== undefined) {
      const parsed = Number(millis);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return parsed;
      }
    }
    const retryAfter = headerValue(headers, 'retry-after');
    if (retryAfter !== undefined) {
      const seconds = Number(retryAfter);
      if (Number.isFinite(seconds) && seconds >= 0) {
        return seconds * 1000;
      }
      const retryAt = Date.parse(retryAfter);
      if (!Number.isNaN(retryAt)) {
        return Math.max(0, retryAt - now);
      }
    }
  }
  return retryDelayFromMessage(typeof error.message === 'string' ? error.message : undefined);
}

export function classifyGeminiError(error: unknown): ErrorClassification {
  const status = httpStatus(error);
  const retryAfter = isRecord(error)
    ? retryAfterMs(error, Date.now())
    : undefined;
  const withRetryAfter = (classification: ErrorClassification): ErrorClassification =>
    retryAfter === undefined || classification.retryAfterMs !== undefined
      ? classification
      : { ...classification, retryAfterMs: retryAfter };
  if (status === 429) {
    return withRetryAfter({ retryable: true, status, kind: 'rate_limit' });
  }
  if (status !== undefined && RETRYABLE_SERVER_STATUSES.has(status)) {
    return withRetryAfter({ retryable: true, status, kind: 'server' });
  }
  if (status !== undefined && CLIENT_ERROR_STATUSES.has(status)) {
    return withRetryAfter({ retryable: false, status, kind: 'client' });
  }
  if (status !== undefined) {
    return withRetryAfter({ retryable: false, status, kind: 'unknown' });
  }
  if (isNetworkError(error)) {
    return withRetryAfter({ retryable: true, kind: 'network' });
  }
  return withRetryAfter({ retryable: false, kind: 'unknown' });
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : fallback;
}

function nonNegative(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxAttempts = positiveInteger(options.maxAttempts, DEFAULT_MAX_ATTEMPTS);
  const baseDelayMs = nonNegative(options.baseDelayMs, DEFAULT_BASE_DELAY_MS);
  const maxDelayMs = nonNegative(options.maxDelayMs, DEFAULT_MAX_DELAY_MS);
  const totalBudgetMs = nonNegative(options.totalBudgetMs, DEFAULT_TOTAL_BUDGET_MS);
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;
  const classify = options.classify ?? classifyGeminiError;
  const startedAt = now();

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error: unknown) {
      const classification = classify(error);
      if (!classification.retryable) {
        throw error;
      }
      const exhausted = (): RetriesExhaustedError => new RetriesExhaustedError({
        attempts: attempt,
        lastStatus: classification.status ?? null,
        kind: classification.kind,
      });
      if (attempt === maxAttempts) {
        throw exhausted();
      }
      const elapsedMs = Math.max(0, now() - startedAt);
      const remainingMs = totalBudgetMs - elapsedMs;
      if (remainingMs <= 0) {
        throw exhausted();
      }
      const backoffMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      const jitteredMs = backoffMs * random();
      const retryAfter = classification.retryAfterMs;
      const delayMs = retryAfter === undefined
        ? jitteredMs
        : Math.max(jitteredMs, retryAfter);
      if (delayMs > remainingMs) {
        throw exhausted();
      }
      options.onRetry?.({
        attempt,
        delayMs,
        ...(classification.status === undefined ? {} : { status: classification.status }),
      });
      await sleep(delayMs);
    }
  }

  throw new RetriesExhaustedError({
    attempts: maxAttempts,
    lastStatus: null,
    kind: 'unknown',
  });
}

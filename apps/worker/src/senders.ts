import { withRetry, type ErrorClassification } from '@support-agent/core';
import { z } from 'zod';

export interface OutboundEmail {
  to: string;
  from: string;
  fromName?: string | null;
  replyTo?: string | null;
  subject: string;
  textBody: string;
  inReplyTo?: string | null;
  references?: readonly string[];
  messageId?: string;
}

export interface SendResult {
  providerMessageId: string | null;
}

export interface MessageSender {
  send(message: OutboundEmail): Promise<SendResult>;
}

export class FakeSender implements MessageSender {
  readonly sent: OutboundEmail[] = [];

  async send(message: OutboundEmail): Promise<SendResult> {
    this.sent.push(message);
    return { providerMessageId: `fake-${this.sent.length}` };
  }
}

// Returned when no email provider is configured; the worker keeps jobs queued.
export class EmailNotConfiguredError extends Error {
  constructor() {
    super('email_not_configured');
    this.name = 'EmailNotConfiguredError';
  }
}

export class PostmarkHttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterMs: number | null;

  constructor(status: number, detail: string, retryAfterMs: number | null) {
    super(`Postmark send failed (HTTP ${status}): ${detail}`);
    this.name = 'PostmarkHttpError';
    this.status = status;
    this.retryable = status === 429 || status >= 500;
    this.retryAfterMs = retryAfterMs;
  }
}

const PostmarkSendResponseSchema = z.object({
  MessageID: z.string().optional(),
  ErrorCode: z.number().optional(),
  Message: z.string().optional(),
}).passthrough();

function parseRetryAfter(header: string | null): number | null {
  if (!header) {
    return null;
  }
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const date = Date.parse(header);
  if (Number.isFinite(date)) {
    return Math.max(0, date - Date.now());
  }
  return null;
}

export interface PostmarkSenderOptions {
  serverToken: string;
  fetchImpl?: typeof fetch;
  endpoint?: string;
  maxAttempts?: number;
}

// Sends through the Postmark /email endpoint. Field names verified against
// https://postmarkapp.com/developer/api/email-api (send single email).
export class PostmarkSender implements MessageSender {
  private readonly serverToken: string;
  private readonly fetchImpl: typeof fetch;
  private readonly endpoint: string;
  private readonly maxAttempts: number;

  constructor(options: PostmarkSenderOptions) {
    this.serverToken = options.serverToken;
    this.fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
    this.endpoint = options.endpoint ?? 'https://api.postmarkapp.com/email';
    this.maxAttempts = options.maxAttempts ?? 3;
  }

  private classify(error: unknown): ErrorClassification {
    if (error instanceof PostmarkHttpError) {
      return {
        retryable: error.retryable,
        status: error.status,
        kind: error.retryable ? 'server' : 'client',
        ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
      };
    }
    if (error instanceof Error && error.message.toLowerCase().includes('fetch failed')) {
      return { retryable: true, kind: 'network' };
    }
    return { retryable: false, kind: 'unknown' };
  }

  async send(message: OutboundEmail): Promise<SendResult> {
    const from = message.fromName
      ? `"${message.fromName.replace(/"/g, '')}" <${message.from}>`
      : message.from;
    const headers: Array<{ Name: string; Value: string }> = [];
    if (message.messageId) {
      headers.push({ Name: 'Message-ID', Value: message.messageId });
    }
    if (message.inReplyTo) {
      headers.push({ Name: 'In-Reply-To', Value: message.inReplyTo });
    }
    if (message.references && message.references.length > 0) {
      headers.push({ Name: 'References', Value: message.references.join(' ') });
    }
    const payload = {
      From: from,
      To: message.to,
      Subject: message.subject,
      TextBody: message.textBody,
      ...(message.replyTo ? { ReplyTo: message.replyTo } : {}),
      MessageStream: 'outbound',
      ...(headers.length > 0 ? { Headers: headers } : {}),
    };
    const attempt = async (): Promise<SendResult> => {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Postmark-Server-Token': this.serverToken,
        },
        body: JSON.stringify(payload),
      });
      if (response.ok) {
        const parsed = PostmarkSendResponseSchema.safeParse(await response.json());
        return { providerMessageId: parsed.success ? parsed.data.MessageID ?? null : null };
      }
      const detail = (await response.text().catch(() => '')).slice(0, 300)
        .split(this.serverToken).join('[redacted]');
      throw new PostmarkHttpError(
        response.status,
        detail,
        parseRetryAfter(response.headers.get('Retry-After')),
      );
    };
    return withRetry(attempt, {
      maxAttempts: this.maxAttempts,
      classify: error => this.classify(error),
    });
  }
}

export function createEmailSender(
  env: { POSTMARK_SERVER_TOKEN?: string },
  fetchImpl?: typeof fetch,
): MessageSender {
  if (!env.POSTMARK_SERVER_TOKEN) {
    const unconfigured: MessageSender = {
      send: () => Promise.reject(new EmailNotConfiguredError()),
    };
    return unconfigured;
  }
  return new PostmarkSender({ serverToken: env.POSTMARK_SERVER_TOKEN, fetchImpl });
}

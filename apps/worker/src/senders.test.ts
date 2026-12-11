import { describe, expect, it, vi } from 'vitest';
import {
  createEmailSender,
  EmailNotConfiguredError,
  FakeSender,
  PostmarkHttpError,
  PostmarkSender,
  type OutboundEmail,
} from './senders.ts';

function email(overrides: Partial<OutboundEmail> = {}): OutboundEmail {
  return {
    to: 'customer@example.com',
    from: 'support@bright.example',
    subject: 'Re: Help',
    textBody: 'Here is your answer.',
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('FakeSender', () => {
  it('records sent messages and returns a provider id', async () => {
    const sender = new FakeSender();
    const result = await sender.send(email());
    expect(result.providerMessageId).toBe('fake-1');
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.to).toBe('customer@example.com');
  });
});

describe('PostmarkSender', () => {
  it('posts the documented payload with threading headers', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ MessageID: 'pm-out-1' }));
    const sender = new PostmarkSender({ serverToken: 'token-abc', fetchImpl, maxAttempts: 1 });
    const result = await sender.send(email({
      fromName: 'Bright Support',
      replyTo: 'support+tok@reply.example.com',
      inReplyTo: '<in-1@example.com>',
      references: ['<in-1@example.com>', '<root@example.com>'],
      messageId: '<ticket-t-1@reply.example.com>',
    }));
    expect(result.providerMessageId).toBe('pm-out-1');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.postmarkapp.com/email');
    expect((init.headers as Record<string, string>)['X-Postmark-Server-Token']).toBe('token-abc');
    const payload = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(payload).toMatchObject({
      From: '"Bright Support" <support@bright.example>',
      To: 'customer@example.com',
      Subject: 'Re: Help',
      TextBody: 'Here is your answer.',
      ReplyTo: 'support+tok@reply.example.com',
      MessageStream: 'outbound',
    });
    expect(payload.Headers).toEqual([
      { Name: 'Message-ID', Value: '<ticket-t-1@reply.example.com>' },
      { Name: 'In-Reply-To', Value: '<in-1@example.com>' },
      { Name: 'References', Value: '<in-1@example.com> <root@example.com>' },
    ]);
  });

  it('omits Headers when no threading fields are set', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ MessageID: 'pm-2' }));
    const sender = new PostmarkSender({ serverToken: 't', fetchImpl, maxAttempts: 1 });
    await sender.send(email());
    const payload = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as Record<string, unknown>;
    expect(payload.Headers).toBeUndefined();
    expect(payload.From).toBe('support@bright.example');
  });

  it('does not retry a non-retryable 4xx', async () => {
    const fetchImpl = vi.fn(async () => new Response('invalid address', { status: 422 }));
    const sender = new PostmarkSender({ serverToken: 't', fetchImpl, maxAttempts: 3 });
    const error = await sender.send(email()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PostmarkHttpError);
    expect(error).toMatchObject({ retryable: false, status: 422 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries retryable 5xx up to maxAttempts then throws', async () => {
    const fetchImpl = vi.fn(async () => new Response('boom', { status: 500 }));
    const sender = new PostmarkSender({ serverToken: 't', fetchImpl, maxAttempts: 2 });
    await expect(sender.send(email())).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  }, 15_000);

  it('retries 429 and network failures', async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(jsonResponse({ MessageID: 'pm-3' }));
    const sender = new PostmarkSender({ serverToken: 't', fetchImpl, maxAttempts: 3 });
    const result = await sender.send(email());
    expect(result.providerMessageId).toBe('pm-3');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  }, 15_000);

  it('redacts the server token from error details', async () => {
    const fetchImpl = vi.fn(async () => new Response('bad token-abc here', { status: 400 }));
    const sender = new PostmarkSender({ serverToken: 'token-abc', fetchImpl, maxAttempts: 1 });
    const error = await sender.send(email()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PostmarkHttpError);
    expect((error as Error).message).not.toContain('token-abc');
    expect((error as Error).message).toContain('[redacted]');
  });
});

describe('createEmailSender', () => {
  it('returns a sender that rejects with EmailNotConfiguredError when unset', async () => {
    const sender = createEmailSender({});
    await expect(sender.send(email())).rejects.toBeInstanceOf(EmailNotConfiguredError);
  });

  it('returns a PostmarkSender when the token is set', () => {
    const sender = createEmailSender({ POSTMARK_SERVER_TOKEN: 'tok' });
    expect(sender).toBeInstanceOf(PostmarkSender);
  });
});

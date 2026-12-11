import { describe, expect, it } from 'vitest';
import {
  extractEmailAddress,
  extractReplyText,
  htmlToText,
  isAutoReply,
  parseInboundEmail,
  stripQuotedReply,
  type PostmarkInbound,
} from './email-parse.ts';

function inbound(overrides: Partial<PostmarkInbound> = {}): PostmarkInbound {
  return {
    From: 'Customer <customer@example.com>',
    MessageID: 'pm-1',
    TextBody: 'Hello there.',
    ...overrides,
  };
}

describe('extractEmailAddress', () => {
  it('extracts and lowercases the address', () => {
    expect(extractEmailAddress('Customer Name <CUSTOMER@Example.COM>')).toBe('customer@example.com');
    expect(extractEmailAddress('plain@example.com')).toBe('plain@example.com');
    expect(extractEmailAddress('not-an-email')).toBeNull();
  });
});

describe('stripQuotedReply', () => {
  it('drops >-quoted lines and everything after', () => {
    const text = 'My answer is 42.\n\nOn Mon, Jan 1, 2024 at 10:00 AM Support <s@x.com> wrote:\n> previous\n> quoted';
    expect(stripQuotedReply(text)).toBe('My answer is 42.');
  });

  it('keeps text before the first quote marker', () => {
    expect(stripQuotedReply('line one\n> quoted\nline two')).toBe('line one');
  });
});

describe('htmlToText', () => {
  it('extracts text and drops script/style/head', () => {
    const html = '<html><head><title>T</title><style>.x{}</style></head><body><p>Hello <b>world</b></p><script>bad()</script></body></html>';
    const text = htmlToText(html);
    expect(text).toContain('Hello');
    expect(text).toContain('world');
    expect(text).not.toContain('bad()');
    expect(text).not.toContain('.x{}');
  });
});

describe('extractReplyText', () => {
  it('prefers StrippedTextReply over everything else', () => {
    const email = inbound({
      StrippedTextReply: '  stripped reply  ',
      TextBody: 'full body with quotes',
      HtmlBody: '<p>html</p>',
    });
    expect(extractReplyText(email)).toBe('stripped reply');
  });

  it('quote-strips TextBody when no stripped reply exists', () => {
    const email = inbound({ TextBody: 'new reply\nOn Tue wrote:\n> old stuff' });
    expect(extractReplyText(email)).toBe('new reply');
  });

  it('falls back to HtmlBody converted to text', () => {
    const email = inbound({ TextBody: undefined, HtmlBody: '<div><p>html answer</p></div>' });
    expect(extractReplyText(email)).toContain('html answer');
  });

  it('caps the body at 10k characters', () => {
    const email = inbound({ StrippedTextReply: 'x'.repeat(20_000) });
    expect(extractReplyText(email)).toHaveLength(10_000);
  });
});

describe('isAutoReply', () => {
  it('detects Auto-Submitted', () => {
    expect(isAutoReply(inbound({ Headers: [{ Name: 'Auto-Submitted', Value: 'auto-replied' }] }))).toBe(true);
    expect(isAutoReply(inbound({ Headers: [{ Name: 'Auto-Submitted', Value: 'no' }] }))).toBe(false);
  });

  it('detects bulk precedence and list mail', () => {
    expect(isAutoReply(inbound({ Headers: [{ Name: 'Precedence', Value: 'bulk' }] }))).toBe(true);
    expect(isAutoReply(inbound({ Headers: [{ Name: 'List-Id', Value: '<list.example.com>' }] }))).toBe(true);
    expect(isAutoReply(inbound({ Headers: [{ Name: 'X-Autoreply', Value: 'yes' }] }))).toBe(true);
  });
});

describe('parseInboundEmail', () => {
  it('parses a full Postmark payload', () => {
    const parsed = parseInboundEmail({
      From: 'Jane Doe <JANE@Example.com>',
      FromName: 'Jane Doe',
      Subject: 'Invoice question',
      MessageID: 'pm-abc',
      StrippedTextReply: 'What is this charge?',
      Headers: [
        { Name: 'Message-ID', Value: '<rfc-1@mail.example.com>' },
        { Name: 'In-Reply-To', Value: '<ticket-abc-def@reply.example.com>' },
        { Name: 'References', Value: '<a@x> <b@x>' },
      ],
      Attachments: [{ Name: 'inv.pdf', ContentType: 'application/pdf', ContentLength: 1234 }],
    });
    expect('error' in parsed).toBe(false);
    if ('error' in parsed) {
      return;
    }
    expect(parsed.messageId).toBe('pm-abc');
    expect(parsed.rfcMessageId).toBe('<rfc-1@mail.example.com>');
    expect(parsed.fromAddress).toBe('jane@example.com');
    expect(parsed.fromName).toBe('Jane Doe');
    expect(parsed.subject).toBe('Invoice question');
    expect(parsed.body).toBe('What is this charge?');
    expect(parsed.inReplyTo).toBe('<ticket-abc-def@reply.example.com>');
    expect(parsed.references).toBe('<a@x> <b@x>');
    expect(parsed.attachments).toEqual([
      { name: 'inv.pdf', contentType: 'application/pdf', size: 1234 },
    ]);
  });

  it('falls back to the first In-Reply-To value when comma-separated', () => {
    const parsed = parseInboundEmail(inbound({
      Headers: [{ Name: 'In-Reply-To', Value: '<first@x>, <second@x>' }],
    }));
    expect('error' in parsed).toBe(false);
    if (!('error' in parsed)) {
      expect(parsed.inReplyTo).toBe('<first@x>');
    }
  });

  it('rejects invalid payloads and empty bodies', () => {
    expect(parseInboundEmail({})).toEqual({ error: 'invalid_postmark_payload' });
    expect(parseInboundEmail(inbound({ TextBody: undefined, HtmlBody: undefined, StrippedTextReply: undefined })))
      .toEqual({ error: 'empty_body' });
    expect(parseInboundEmail(inbound({ From: 'no-address-here' })))
      .toEqual({ error: 'invalid_sender' });
  });
});

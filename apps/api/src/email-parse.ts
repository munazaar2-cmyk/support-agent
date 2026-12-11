import { z } from 'zod';
import { parse } from 'node-html-parser';

// Field names verified against the official Postmark inbound webhook docs:
// https://postmarkapp.com/developer/webhooks/inbound-webhook
// https://postmarkapp.com/developer/user-guide/inbound/parse-an-email
const RecipientSchema = z.object({
  Email: z.string(),
  Name: z.string().optional(),
  MailboxHash: z.string().optional(),
}).passthrough();

const HeaderSchema = z.object({
  Name: z.string(),
  Value: z.string(),
}).passthrough();

const AttachmentSchema = z.object({
  Name: z.string().optional(),
  Content: z.string().optional(),
  ContentType: z.string().optional(),
  ContentLength: z.number().optional(),
}).passthrough();

export const PostmarkInboundSchema = z.object({
  From: z.string().min(1).max(320),
  FromName: z.string().max(500).optional(),
  FromFull: RecipientSchema.optional(),
  To: z.string().max(2000).optional(),
  ToFull: z.array(RecipientSchema).optional(),
  Cc: z.string().max(2000).optional(),
  Subject: z.string().max(2000).optional(),
  MessageID: z.string().min(1).max(500),
  ReplyTo: z.string().max(320).optional(),
  Date: z.string().max(200).optional(),
  TextBody: z.string().max(2_000_000).optional(),
  HtmlBody: z.string().max(2_000_000).optional(),
  StrippedTextReply: z.string().max(2_000_000).optional(),
  MessageStream: z.string().max(100).optional(),
  Headers: z.array(HeaderSchema).max(500).optional(),
  Attachments: z.array(AttachmentSchema).max(100).optional(),
}).passthrough();

export type PostmarkInbound = z.infer<typeof PostmarkInboundSchema>;

export interface ParsedInboundEmail {
  messageId: string;
  rfcMessageId: string | null;
  fromAddress: string;
  fromName: string | null;
  subject: string;
  body: string;
  inReplyTo: string | null;
  references: string | null;
  autoSubmitted: string | null;
  precedence: string | null;
  hasAutoReplyHeaders: boolean;
  attachments: Array<{ name: string; contentType: string; size: number }>;
}

const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

export function extractEmailAddress(from: string): string | null {
  const match = EMAIL_ADDRESS.exec(from);
  return match ? match[0].toLowerCase() : null;
}

function headerValue(headers: PostmarkInbound['Headers'], name: string): string | null {
  if (!headers) {
    return null;
  }
  const lowered = name.toLowerCase();
  const found = headers.find(header => header.Name.toLowerCase() === lowered);
  return found ? found.Value : null;
}

function firstHeaderValue(value: string | null): string | null {
  if (!value) {
    return null;
  }
  const first = value.split(',')[0]?.trim();
  return first && first.length > 0 ? first : null;
}

// Conservative quote stripping: drop lines starting with '>' and everything
// from an "On ... wrote:" attribution line onward.
export function stripQuotedReply(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) {
      break;
    }
    if (/^\s*On .{0,200} wrote:\s*$/i.test(line)) {
      break;
    }
    if (/^-+\s*Original Message\s*-+/i.test(line)) {
      break;
    }
    kept.push(line);
  }
  return kept.join('\n').trim();
}

export function htmlToText(html: string): string {
  const root = parse(html);
  for (const node of root.querySelectorAll('script,style,noscript,head')) {
    node.remove();
  }
  const text = root.structuredText;
  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractReplyText(email: PostmarkInbound): string {
  const stripped = email.StrippedTextReply?.trim();
  if (stripped && stripped.length > 0) {
    return stripped.slice(0, 10_000);
  }
  const textBody = email.TextBody?.trim();
  if (textBody && textBody.length > 0) {
    return stripQuotedReply(textBody).slice(0, 10_000);
  }
  const htmlBody = email.HtmlBody?.trim();
  if (htmlBody && htmlBody.length > 0) {
    return htmlToText(htmlBody).slice(0, 10_000);
  }
  return '';
}

export function isAutoReply(email: PostmarkInbound): boolean {
  const autoSubmitted = headerValue(email.Headers, 'Auto-Submitted');
  if (autoSubmitted && autoSubmitted.trim().toLowerCase() !== 'no') {
    return true;
  }
  const precedence = headerValue(email.Headers, 'Precedence')?.trim().toLowerCase();
  if (precedence === 'bulk' || precedence === 'junk' || precedence === 'auto_reply' || precedence === 'auto-reply') {
    return true;
  }
  if (headerValue(email.Headers, 'X-Autoreply') !== null) {
    return true;
  }
  if (headerValue(email.Headers, 'X-Autorespond') !== null) {
    return true;
  }
  if (headerValue(email.Headers, 'List-Id') !== null) {
    return true;
  }
  return false;
}

export function parseInboundEmail(raw: unknown): ParsedInboundEmail | { error: string } {
  const parsed = PostmarkInboundSchema.safeParse(raw);
  if (!parsed.success) {
    return { error: 'invalid_postmark_payload' };
  }
  const email = parsed.data;
  const fromAddress = extractEmailAddress(email.FromFull?.Email ?? email.From);
  if (!fromAddress) {
    return { error: 'invalid_sender' };
  }
  const body = extractReplyText(email);
  if (body.length === 0) {
    return { error: 'empty_body' };
  }
  const rfcMessageId = headerValue(email.Headers, 'Message-ID') ??
    headerValue(email.Headers, 'Message-Id');
  return {
    messageId: email.MessageID,
    rfcMessageId: rfcMessageId?.trim() || null,
    fromAddress,
    fromName: email.FromName?.trim() || email.FromFull?.Name?.trim() || null,
    subject: (email.Subject ?? '').trim() || '(no subject)',
    body,
    inReplyTo: firstHeaderValue(headerValue(email.Headers, 'In-Reply-To')),
    // References is a space-separated list; keep the full header value.
    references: headerValue(email.Headers, 'References'),
    autoSubmitted: headerValue(email.Headers, 'Auto-Submitted'),
    precedence: headerValue(email.Headers, 'Precedence'),
    hasAutoReplyHeaders: isAutoReply(email),
    attachments: (email.Attachments ?? []).map(attachment => ({
      name: attachment.Name ?? 'attachment',
      contentType: attachment.ContentType ?? 'application/octet-stream',
      size: attachment.ContentLength ?? 0,
    })),
  };
}

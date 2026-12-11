/**
 * Renders untrusted message content as plain text. React escapes the value,
 * so markup in customer input can never become live HTML.
 */
export function MessageBody({ body }: { body: string }) {
  return <p className="whitespace-pre-wrap text-sm">{body}</p>;
}

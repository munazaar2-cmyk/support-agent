export function buildCsp(supabaseOrigin: string, allowEval = false): string {
  const connectSrc = ["'self'", supabaseOrigin].filter(Boolean).join(' ');
  // Next.js emits per-request nonces only for dynamically rendered routes;
  // static routes (e.g. /login) can never carry one, and 'strict-dynamic'
  // disables the 'self' host allowlist, which left every page without
  // working JavaScript. 'unsafe-inline' is required for Next's inline
  // bootstrap scripts until nonce coverage is complete.
  const scriptSrc = `'self' 'unsafe-inline'${allowEval ? " 'unsafe-eval'" : ''}`;
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    `connect-src ${connectSrc}`,
    "font-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

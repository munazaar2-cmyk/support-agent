export function buildCsp(
  nonce: string,
  supabaseOrigin: string,
  allowEval = false,
): string {
  const connectSrc = ["'self'", supabaseOrigin].filter(Boolean).join(' ');
  // React dev mode (Turbopack) requires eval() for callstack reconstruction;
  // production builds never need it, so it stays forbidden there.
  const scriptSrc = `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${allowEval ? " 'unsafe-eval'" : ''}`;
  return [
    "default-src 'self'",
    scriptSrc,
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

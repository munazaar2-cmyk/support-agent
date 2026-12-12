import { NextRequest } from 'next/server';
import { updateSession } from './lib/supabase/middleware.ts';
import { buildCsp } from './lib/csp.ts';

const SUPABASE_ORIGIN = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';

export async function middleware(request: NextRequest) {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const nonce = btoa(String.fromCharCode(...bytes));
  const csp = buildCsp(nonce, SUPABASE_ORIGIN, process.env.NODE_ENV !== 'production');

  // Propagate nonce + CSP to Server Components via request headers; Next.js
  // parses the nonce out of the CSP header for its own bootstrap scripts.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  const response = await updateSession(
    new NextRequest(request.url, { headers: requestHeaders }),
  );
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|widget.js).*)'],
};

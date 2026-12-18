import { NextRequest } from 'next/server';
import { updateSession } from './lib/supabase/middleware.ts';
import { buildCsp } from './lib/csp.ts';

const SUPABASE_ORIGIN = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';

export async function middleware(request: NextRequest) {
  const csp = buildCsp(SUPABASE_ORIGIN, process.env.NODE_ENV !== 'production');

  const requestHeaders = new Headers(request.headers);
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

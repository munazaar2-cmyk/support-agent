import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { dashboardEnv } from '../env.ts';

export async function createClient() {
  const env = dashboardEnv();
  const cookieStore = await cookies();
  return createServerClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component — session refresh is handled by
          // middleware, so ignoring is safe here.
        }
      },
    },
  });
}

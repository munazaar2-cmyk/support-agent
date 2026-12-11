import { exportAuditCsv } from '@support-agent/db';
import { requirePermissionOrThrow, AuthError } from '../../../lib/auth.ts';

function isRedirect(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'digest' in error &&
    typeof (error as { digest?: unknown }).digest === 'string' &&
    (error as { digest: string }).digest.startsWith('NEXT_REDIRECT')
  );
}

export async function GET(request: Request) {
  try {
    const ctx = await requirePermissionOrThrow('audit.export');
    const url = new URL(request.url);
    const actor = url.searchParams.get('actor') ?? undefined;
    const event = url.searchParams.get('event') ?? undefined;
    const csv = await exportAuditCsv(ctx.tenantId, { actor, event });
    return new Response(csv, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="audit-log.csv"',
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    if (isRedirect(error)) throw error;
    if (error instanceof AuthError) {
      return new Response('Forbidden', { status: 403 });
    }
    return new Response('Export failed', { status: 500 });
  }
}

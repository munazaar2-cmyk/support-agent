import Link from 'next/link';
import { listAccessRequests } from '@support-agent/db';
import { requirePlatformAdmin } from '../../lib/auth.ts';
import { signOutAction } from '../(app)/actions.ts';
import { ReviewControls } from './review-controls.tsx';
import { PRODUCT_NAME } from '../../lib/product.ts';

const STATUS_FILTERS = ['pending', 'approved', 'rejected', 'all'] as const;

export default async function AccessRequestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const admin = await requirePlatformAdmin();
  const params = await searchParams;
  const statusParam = typeof params.status === 'string' ? params.status : 'pending';
  const status = STATUS_FILTERS.includes(statusParam as never)
    ? (statusParam as (typeof STATUS_FILTERS)[number])
    : 'pending';

  const requests = await listAccessRequests(admin.user.id, {
    status: status === 'all' ? null : status,
  });

  return (
    <main className="mx-auto max-w-4xl px-4 py-8">
      <header className="mb-6 flex items-center justify-between">
        <div>
          <Link href="/" className="text-sm font-semibold text-accent">
            {PRODUCT_NAME}
          </Link>
          <h1 className="text-xl font-bold">Access requests</h1>
        </div>
        <div className="flex items-center gap-4">
          <Link href="/" className="text-sm text-muted hover:text-fg">
            Back to app
          </Link>
          <form action={signOutAction}>
            <button type="submit" className="text-sm text-muted hover:text-fg">
              Sign out
            </button>
          </form>
        </div>
      </header>

      <nav className="mb-4 flex gap-2 text-sm">
        {STATUS_FILTERS.map(s => (
          <Link
            key={s}
            href={`/access-requests?status=${s}`}
            className={`rounded px-3 py-1 ${
              s === status ? 'bg-accent text-accent-fg' : 'bg-bg text-muted hover:text-fg'
            }`}
          >
            {s}
          </Link>
        ))}
      </nav>

      {requests.length === 0 ? (
        <p className="rounded border border-line bg-panel p-6 text-sm text-muted">
          No {status === 'all' ? '' : status} requests.
        </p>
      ) : (
        <ul className="space-y-4">
          {requests.map(r => (
            <li key={r.id} className="rounded border border-line bg-panel p-4">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <p className="font-medium">
                    {r.name} <span className="text-muted">· {r.email}</span>
                  </p>
                  <p className="text-xs text-muted">
                    {r.company}
                    {r.website ? ` · ${r.website}` : ''}
                  </p>
                </div>
                <span className="rounded bg-bg px-2 py-0.5 text-xs text-muted">
                  {r.status}
                </span>
              </div>
              <dl className="mb-3 grid grid-cols-1 gap-1 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted">Support tool today</dt>
                  <dd className="whitespace-pre-wrap">{r.currentTool}</dd>
                </div>
                {r.message ? (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted">Message</dt>
                    <dd className="whitespace-pre-wrap">{r.message}</dd>
                  </div>
                ) : null}
              </dl>
              {r.reviewNote ? (
                <p className="mb-3 text-xs text-muted">Admin note: {r.reviewNote}</p>
              ) : null}
              {r.status === 'pending' ? (
                <ReviewControls requestId={r.id} />
              ) : r.inviteSentAt ? (
                <p className="text-xs text-muted">
                  Invite sent {new Date(r.inviteSentAt).toISOString()}
                </p>
              ) : (
                <p className="text-xs text-muted">
                  Approved — the invite link was shown once during review. Only
                  its hash is stored, so it cannot be displayed again; reject
                  and re-approve is not possible, so copy it when it appears.
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

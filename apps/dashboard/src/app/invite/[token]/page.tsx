import Link from 'next/link';
import { getInviteByTokenHash, hashInviteToken } from '@support-agent/db';
import { PRODUCT_NAME } from '../../../lib/product.ts';
import { InviteForm } from './invite-form.tsx';

export const dynamic = 'force-dynamic';

export default async function InvitePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const invite = await getInviteByTokenHash(hashInviteToken(token));
  const valid =
    invite !== null &&
    invite.acceptedAt === null &&
    new Date(invite.expiresAt) > new Date();

  return (
    <main className="flex min-h-screen items-center justify-center px-6 py-12">
      <div className="w-full max-w-md rounded-2xl border border-line bg-card p-8">
        <Link href="/" className="text-sm font-semibold text-accent">
          {PRODUCT_NAME}
        </Link>
        <h1 className="mt-4 text-xl font-bold">You&apos;re invited</h1>
        {valid && invite ? (
          <>
            <p className="mt-2 text-sm text-muted">
              Set a password to create your workspace. This link works once and
              expires {new Date(invite.expiresAt).toLocaleDateString()}.
            </p>
            <InviteForm token={token} email={invite.email} company={invite.company} />
          </>
        ) : (
          <div className="mt-4">
            <p className="rounded-lg border border-line bg-bg p-4 text-sm text-muted">
              This invite link is invalid, already used, or has expired. Ask the
              person who invited you for a new one.
            </p>
            <Link href="/" className="mt-4 inline-block text-sm text-accent hover:underline">
              Back to {PRODUCT_NAME}
            </Link>
          </div>
        )}
      </div>
    </main>
  );
}

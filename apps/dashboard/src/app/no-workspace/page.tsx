import { signOutAction } from '../(app)/actions.ts';

export default function NoWorkspacePage() {
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="max-w-md rounded-lg border border-line bg-card p-8 text-center">
        <h1 className="text-xl font-semibold">No workspace</h1>
        <p className="mt-2 text-sm text-muted">
          Your account is not a member of any workspace yet. Ask an owner to add
          you, or run{' '}
          <code className="rounded bg-bg px-1">pnpm members:add</code> with your
          user id.
        </p>
        <form action={signOutAction} className="mt-6">
          <button
            type="submit"
            className="rounded border border-line px-4 py-2 text-sm hover:bg-bg"
          >
            Sign out
          </button>
        </form>
      </div>
    </main>
  );
}

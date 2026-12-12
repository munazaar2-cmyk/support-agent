'use client';

import { useActionState } from 'react';
import { acceptInviteAction, type InviteAcceptState } from './actions.ts';

const initialState: InviteAcceptState = { ok: false, error: null };

const inputClass =
  'mt-1 w-full rounded-lg border border-line bg-card px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20';

export function InviteForm({ token, email, company }: { token: string; email: string; company: string }) {
  const [state, formAction, pending] = useActionState(acceptInviteAction, initialState);

  return (
    <form action={formAction} className="mt-6 space-y-4">
      <input type="hidden" name="token" value={token} />
      <div>
        <p className="text-sm text-muted">Workspace</p>
        <p className="font-medium">{company}</p>
      </div>
      <div>
        <label htmlFor="invite-email" className="block text-sm font-medium">
          Email
        </label>
        <input
          id="invite-email"
          type="email"
          value={email}
          readOnly
          className={`${inputClass} bg-bg text-muted`}
        />
      </div>
      <div>
        <label htmlFor="invite-password" className="block text-sm font-medium">
          Choose a password
        </label>
        <input
          id="invite-password"
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          className={inputClass}
        />
        <p className="mt-1 text-xs text-muted">At least 8 characters.</p>
      </div>
      {state.error ? (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-accent-fg transition hover:opacity-90 disabled:opacity-50"
      >
        {pending ? 'Creating workspace…' : 'Create workspace'}
      </button>
    </form>
  );
}

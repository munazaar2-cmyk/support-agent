'use client';

import { useActionState } from 'react';
import { submitAccessRequestAction, type AccessRequestState } from '../../app/public-actions.ts';

const initialState: AccessRequestState = { ok: false, error: null };

const inputClass =
  'mt-1 w-full rounded-lg border border-line bg-card px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20';
const labelClass = 'block text-sm font-medium';

export function RequestAccessForm() {
  const [state, formAction, pending] = useActionState(submitAccessRequestAction, initialState);

  if (state.ok) {
    return (
      <div className="rounded-xl border border-success/30 bg-success/10 p-6 text-center">
        <p className="font-medium text-success">Request received.</p>
        <p className="mt-1 text-sm text-muted">
          Thanks for your interest — we review every request and will reach out by email.
        </p>
      </div>
    );
  }

  return (
    <form action={formAction} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="ra-name" className={labelClass}>
            Name
          </label>
          <input id="ra-name" name="name" type="text" required maxLength={200} autoComplete="name" className={inputClass} />
        </div>
        <div>
          <label htmlFor="ra-email" className={labelClass}>
            Work email
          </label>
          <input id="ra-email" name="email" type="email" required maxLength={320} autoComplete="email" className={inputClass} />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="ra-company" className={labelClass}>
            Company
          </label>
          <input id="ra-company" name="company" type="text" required maxLength={200} autoComplete="organization" className={inputClass} />
        </div>
        <div>
          <label htmlFor="ra-website" className={labelClass}>
            Website <span className="font-normal text-muted">(optional)</span>
          </label>
          <input id="ra-website" name="website" type="text" maxLength={500} placeholder="https://" className={inputClass} />
        </div>
      </div>
      <div>
        <label htmlFor="ra-tool" className={labelClass}>
          What do you use for support today? <span className="font-normal text-muted">(optional)</span>
        </label>
        <input id="ra-tool" name="currentTool" type="text" maxLength={200} placeholder="e.g. Zendesk, Intercom, email…" className={inputClass} />
      </div>
      <div>
        <label htmlFor="ra-message" className={labelClass}>
          Anything we should know? <span className="font-normal text-muted">(optional)</span>
        </label>
        <textarea id="ra-message" name="message" rows={3} maxLength={4000} className={inputClass} />
      </div>
      {/* Honeypot — hidden from humans, bots fill it in. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label htmlFor="ra-fax">Fax</label>
        <input id="ra-fax" name="fax" type="text" tabIndex={-1} autoComplete="off" />
      </div>
      {state.error ? (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-accent-fg transition hover:opacity-90 disabled:opacity-50 sm:w-auto"
      >
        {pending ? 'Sending…' : 'Request access'}
      </button>
    </form>
  );
}

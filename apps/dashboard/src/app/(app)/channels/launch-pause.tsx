'use client';

import { useTransition } from 'react';
import { launchTenantAction, pauseTenantAction } from '../onboarding/actions.ts';

export function LaunchPauseButton({ live }: { live: boolean }) {
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          if (live) await pauseTenantAction();
          else await launchTenantAction();
        })
      }
      className={`rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50 ${
        live
          ? 'border border-red-600 text-red-700 hover:bg-red-50'
          : 'bg-accent text-accent-fg'
      }`}
    >
      {pending ? 'Working…' : live ? 'Pause agent' : 'Launch agent'}
    </button>
  );
}

'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { markActionDoneAction } from '../actions.ts';

export function MarkDoneButton({ actionId }: { actionId: string }) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          await markActionDoneAction(actionId);
          router.refresh();
        })
      }
      className="rounded border border-line px-2 py-0.5 text-xs hover:bg-bg disabled:opacity-50"
    >
      Mark as done
    </button>
  );
}

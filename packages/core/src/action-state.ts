export const ACTION_STATUSES = [
  'proposed',
  'approved',
  'executing',
  'executed',
  'failed',
  'rejected',
  'expired',
] as const;

export type ActionStatus = (typeof ACTION_STATUSES)[number];

export const ACTION_TRANSITIONS = {
  proposed: ['approved', 'rejected', 'expired'],
  approved: ['executing', 'rejected'],
  executing: ['executed', 'failed'],
  executed: [],
  failed: ['executing'],
  rejected: [],
  expired: [],
} as const satisfies Record<ActionStatus, readonly ActionStatus[]>;

export function canTransition(from: ActionStatus, to: ActionStatus): boolean {
  const allowed: readonly ActionStatus[] = ACTION_TRANSITIONS[from];
  return allowed.includes(to);
}

export function transition(from: ActionStatus, to: ActionStatus): ActionStatus {
  if (!canTransition(from, to)) {
    throw new Error(`Illegal action transition: ${from} -> ${to}`);
  }
  return to;
}

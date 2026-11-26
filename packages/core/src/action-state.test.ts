import { describe, expect, it } from 'vitest';
import {
  ACTION_STATUSES,
  ACTION_TRANSITIONS,
  canTransition,
  transition,
  type ActionStatus,
} from './action-state.ts';

const allowedPairs: Array<readonly [ActionStatus, ActionStatus]> = [];
for (const from of ACTION_STATUSES) {
  for (const to of ACTION_TRANSITIONS[from]) {
    allowedPairs.push([from, to]);
  }
}

const allowedPairKeys = new Set(allowedPairs.map(([from, to]) => `${from}:${to}`));
const allPairs = ACTION_STATUSES.flatMap(from =>
  ACTION_STATUSES.map(to => [from, to] as const)
);
const illegalPairs = allPairs.filter(([from, to]) => !allowedPairKeys.has(`${from}:${to}`));

describe('action state machine', () => {
  it.each(allowedPairs)('allows %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
    expect(transition(from, to)).toBe(to);
  });

  it.each(illegalPairs)('rejects %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(false);
    expect(() => transition(from, to)).toThrow(/Illegal action transition/);
  });
});

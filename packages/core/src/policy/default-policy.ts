import { z } from 'zod';
import {
  PolicyRuleSchema,
  type PolicyRule,
} from './policy.ts';

export const DEFAULT_POLICY_LINES = [
  'Refund requests must be made within 14 days of payment.',
  'Refunds are not available when account usage is high.',
  'Annual-plan refunds within the refund window are prorated and cannot exceed the amount paid.',
  'Before cancellation, offer a one-month pause or a 30% discount.',
  'Cancel only after the customer declines the retention offer.',
] as const;

export const DEFAULT_POLICY_RULES: PolicyRule[] = z.array(PolicyRuleSchema).parse([
  {
    id: 'refund-high-usage',
    priority: 100,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'refund' },
      { field: 'usageLevel', operator: 'eq', value: 'high' },
    ],
    outcome: 'deny',
    sourceLine: DEFAULT_POLICY_LINES[1],
  },
  {
    id: 'refund-window-expired',
    priority: 90,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'refund' },
      { field: 'daysSincePayment', operator: 'gt', value: 14 },
    ],
    outcome: 'deny',
    sourceLine: DEFAULT_POLICY_LINES[0],
  },
  {
    id: 'annual-prorated-refund',
    priority: 80,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'refund' },
      { field: 'planName', operator: 'eq', value: 'annual' },
    ],
    outcome: 'allow',
    sourceLine: DEFAULT_POLICY_LINES[2],
  },
  {
    id: 'standard-refund-window',
    priority: 70,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'refund' },
      { field: 'daysSincePayment', operator: 'lte', value: 14 },
    ],
    outcome: 'allow',
    sourceLine: DEFAULT_POLICY_LINES[0],
  },
  {
    id: 'cancellation-retention-offer',
    priority: 100,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'cancellation' },
      { field: 'retentionOfferState', operator: 'eq', value: 'none' },
    ],
    outcome: 'offer_retention',
    retentionOffers: [
      { type: 'pause', parameters: { months: 1 } },
      { type: 'discount', parameters: { percent: 30 } },
    ],
    sourceLine: DEFAULT_POLICY_LINES[3],
  },
  {
    id: 'cancellation-after-decline',
    priority: 90,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'cancellation' },
      { field: 'retentionOfferState', operator: 'eq', value: 'declined' },
    ],
    outcome: 'allow',
    sourceLine: DEFAULT_POLICY_LINES[4],
  },
  {
    id: 'cancellation-retention-pending',
    priority: 80,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'cancellation' },
      { field: 'retentionOfferState', operator: 'eq', value: 'offered' },
    ],
    outcome: 'needs_human',
    sourceLine: DEFAULT_POLICY_LINES[4],
  },
  {
    id: 'cancellation-retention-accepted',
    priority: 80,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'cancellation' },
      { field: 'retentionOfferState', operator: 'eq', value: 'accepted' },
    ],
    outcome: 'deny',
    sourceLine: 'Do not cancel when the customer accepts a retention offer.',
  },
  {
    id: 'default-human-review',
    priority: -1,
    conditions: [],
    outcome: 'needs_human',
    sourceLine: 'Requests not covered by this policy require human review.',
  },
]);

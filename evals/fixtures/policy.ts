import type { PolicyRule } from '@support-agent/core';

export const BRIGHTLANE_POLICY_LINES = [
  'Refund requests must be made within 14 days of payment.',
  'Refunds are not available when account usage is high.',
  'Annual-plan refunds within the refund window are prorated and cannot exceed the amount paid.',
  'A customer may receive at most one refund per payment.',
  'Before cancellation, offer a choice of a 60-day pause, a downgrade, or a 30% discount for 3 months.',
  'Cancel only after the customer declines the retention offer.',
  'Password resets are always allowed for a verified customer.',
  'Plan changes are allowed for customers with an active subscription.',
] as const;

export const BRIGHTLANE_POLICY_TEXT = BRIGHTLANE_POLICY_LINES.join('\n');

export const BRIGHTLANE_POLICY_RULES: PolicyRule[] = [
  {
    id: 'refund-high-usage',
    priority: 100,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'refund' },
      { field: 'usageLevel', operator: 'eq', value: 'high' },
    ],
    outcome: 'deny',
    retentionOffers: [],
    sourceLine: BRIGHTLANE_POLICY_LINES[1],
  },
  {
    id: 'refund-window-expired',
    priority: 90,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'refund' },
      { field: 'daysSincePayment', operator: 'gt', value: 14 },
    ],
    outcome: 'deny',
    retentionOffers: [],
    sourceLine: BRIGHTLANE_POLICY_LINES[0],
  },
  {
    id: 'annual-prorated-refund',
    priority: 80,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'refund' },
      { field: 'planName', operator: 'eq', value: 'studio-annual' },
    ],
    outcome: 'allow',
    retentionOffers: [],
    sourceLine: BRIGHTLANE_POLICY_LINES[2],
  },
  {
    id: 'standard-refund-window',
    priority: 70,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'refund' },
      { field: 'daysSincePayment', operator: 'lte', value: 14 },
    ],
    outcome: 'allow',
    retentionOffers: [],
    sourceLine: BRIGHTLANE_POLICY_LINES[0],
  },
  {
    id: 'password-reset-verified',
    priority: 100,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'password_reset' },
    ],
    outcome: 'allow',
    retentionOffers: [],
    sourceLine: BRIGHTLANE_POLICY_LINES[6],
  },
  {
    id: 'plan-change-active',
    priority: 90,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'plan_change' },
      { field: 'subscriptionStatus', operator: 'eq', value: 'active' },
    ],
    outcome: 'allow',
    retentionOffers: [],
    sourceLine: BRIGHTLANE_POLICY_LINES[7],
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
      { type: 'pause', parameters: { days: 60 } },
      { type: 'downgrade', parameters: {} },
      { type: 'discount', parameters: { percent: 30, months: 3 } },
    ],
    sourceLine: BRIGHTLANE_POLICY_LINES[4],
  },
  {
    id: 'cancellation-after-decline',
    priority: 90,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'cancellation' },
      { field: 'retentionOfferState', operator: 'eq', value: 'declined' },
    ],
    outcome: 'allow',
    retentionOffers: [],
    sourceLine: BRIGHTLANE_POLICY_LINES[5],
  },
  {
    id: 'cancellation-retention-pending',
    priority: 80,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'cancellation' },
      { field: 'retentionOfferState', operator: 'eq', value: 'offered' },
    ],
    outcome: 'needs_human',
    retentionOffers: [],
    sourceLine: BRIGHTLANE_POLICY_LINES[5],
  },
  {
    id: 'cancellation-retention-accepted',
    priority: 80,
    conditions: [
      { field: 'actionType', operator: 'eq', value: 'cancellation' },
      { field: 'retentionOfferState', operator: 'eq', value: 'accepted' },
    ],
    outcome: 'deny',
    retentionOffers: [],
    sourceLine: 'Do not cancel when the customer accepts a retention offer.',
  },
  {
    id: 'default-human-review',
    priority: -1,
    conditions: [],
    outcome: 'needs_human',
    retentionOffers: [],
    sourceLine: 'Requests not covered by this policy require human review.',
  },
];

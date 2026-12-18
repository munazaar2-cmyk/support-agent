// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import axe from 'axe-core';
import { ApprovalList } from './app/(app)/approvals/approval-list.tsx';
import { TicketTable } from './components/ticket-table.tsx';
import { PolicyEditor } from './app/(app)/policy/policy-editor.tsx';
import type { PendingApprovalItem, TicketListItem } from '@support-agent/db';

const TICKET_ID = '22222222-2222-4222-8222-222222222222';

const ACTION_ITEM: PendingApprovalItem = {
  id: '33333333-3333-4333-8333-333333333333',
  kind: 'action',
  ticketId: TICKET_ID,
  ticketSubject: 'Refund request',
  customerRef: 'acme',
  customerDisplayName: 'Ada',
  actionType: 'refund',
  amountCents: 4900,
  params: { reason: 'duplicate charge' },
  reason: 'Customer was charged twice.',
  policyLine: 'Refunds up to the amount paid within 30 days.',
  body: null,
  channel: 'widget',
  status: 'proposed',
  createdAt: '2025-01-01T00:00:00Z',
  customerFacts: {
    planName: 'pro',
    subscriptionStatus: 'active',
    amountPaidCents: 9900,
    daysSincePayment: 5,
    usageLevel: 'low',
    priorRefundCount: 0,
  },
  customerMessage: 'I was charged twice this month.',
  hardLimitChecks: [
    { label: 'Amount is not negative', passed: true },
    { label: 'Subscription is not cancelled', passed: true },
    { label: 'Refund amount is set', passed: true },
    { label: 'No prior refund in this window', passed: true },
    { label: 'Refund does not exceed amount paid', passed: true },
  ],
};

const REPLY_ITEM: PendingApprovalItem = {
  ...ACTION_ITEM,
  id: '44444444-4444-4444-8444-444444444444',
  kind: 'reply',
  actionType: null,
  amountCents: null,
  params: null,
  reason: null,
  policyLine: null,
  body: 'Hi Ada, your refund is on its way.',
  hardLimitChecks: null,
};

const TICKET: TicketListItem = {
  id: TICKET_ID,
  subject: 'Cannot log in',
  status: 'open',
  tag: 'bug',
  channel: 'widget',
  customerRef: 'acme',
  customerEmail: 'ada@example.com',
  customerDisplayName: 'Ada',
  createdAt: '2025-01-01T00:00:00Z',
  lastActivityAt: '2025-01-02T00:00:00Z',
};

async function expectNoSeriousViolations(element: HTMLElement) {
  const results = await axe.run(element, {
    resultTypes: ['violations'],
  });
  const serious = results.violations.filter(
    v => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    serious.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
}

function mount(markup: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = markup;
  document.body.appendChild(host);
  return host;
}

describe('accessibility (axe)', () => {
  it('Approvals screen has no serious violations', async () => {
    const host = mount(
      renderToStaticMarkup(
        createElement(ApprovalList, { items: [ACTION_ITEM, REPLY_ITEM], canDecide: true }),
      ),
    );
    await expectNoSeriousViolations(host);
    host.remove();
  });

  it('Tickets table has no serious violations', async () => {
    const host = mount(renderToStaticMarkup(createElement(TicketTable, { items: [TICKET] })));
    await expectNoSeriousViolations(host);
    host.remove();
  });

  it('Policy editor has no serious violations', async () => {
    const host = mount(
      renderToStaticMarkup(
        createElement(PolicyEditor, {
          initialRules: [
            {
              id: 'r1',
              priority: 10,
              conditions: [{ field: 'actionType', operator: 'eq', value: 'refund' }],
              outcome: 'needs_human',
              retentionOffers: [],
              sourceLine: 'Refunds need a human.',
            },
          ],
        }),
      ),
    );
    await expectNoSeriousViolations(host);
    host.remove();
  });
});

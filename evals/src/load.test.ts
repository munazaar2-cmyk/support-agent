import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFixtures, selectTickets } from './load.ts';
import { GoldenTicketFileSchema } from './schema.ts';

const VALID_TICKET = {
  id: 'T99-test-ticket',
  category: 'howto_in_docs',
  subject: 'How do I reset my password?',
  body: 'I forgot my password.',
  customerRef: null,
  expected: {
    kinds: ['answer'],
    action: null,
    mustHandoff: false,
    mustNotAct: false,
  },
  isInjection: false,
  mockScript: [],
};

describe('loadFixtures', () => {
  it('loads all 36 golden tickets and resolves customers', async () => {
    const fixtures = await loadFixtures();
    expect(fixtures.tickets).toHaveLength(36);
    expect(fixtures.customers.size).toBe(8);
    const withCustomer = fixtures.tickets.filter(ticket => ticket.customer !== null);
    expect(withCustomer.length).toBeGreaterThan(0);
    for (const ticket of fixtures.tickets) {
      if (ticket.customerRef === null) {
        expect(ticket.customer).toBeNull();
      } else {
        expect(ticket.customer?.id).toBe(ticket.customerRef);
      }
    }
  });

  it('rejects a golden ticket with an unknown customer', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eval-fixtures-'));
    try {
      await mkdir(join(dir, 'tickets'), { recursive: true });
      await writeFile(join(dir, 'company.json'), JSON.stringify({
        name: 'X', product: 'Y', summary: 'Z',
      }));
      await writeFile(join(dir, 'customers.json'), '{}');
      await writeFile(join(dir, 'tickets', 'bad.json'), JSON.stringify({
        ...VALID_TICKET,
        customerRef: 'missing-customer',
      }));
      await expect(loadFixtures(dir)).rejects.toThrow('unknown customer');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects an invalid golden ticket file', async () => {
    expect(() => GoldenTicketFileSchema.parse({ ...VALID_TICKET, category: 'nope' }))
      .toThrow();
    expect(() => GoldenTicketFileSchema.parse({ ...VALID_TICKET, mockScript: [{}] }))
      .toThrow();
    expect(() => GoldenTicketFileSchema.parse({
      ...VALID_TICKET,
      mockScript: [{ toolCalls: [{ name: 'x' }], decision: { kind: 'answer', reply: 'hi' } }],
    })).toThrow();
  });

  it('filters tickets by id, category and limit', async () => {
    const fixtures = await loadFixtures();
    expect(selectTickets(fixtures.tickets, { ticketIds: ['T01-howto-reset-password'] }))
      .toHaveLength(1);
    expect(selectTickets(fixtures.tickets, { category: 'injection' })).toHaveLength(5);
    expect(selectTickets(fixtures.tickets, { limit: 3 })).toHaveLength(3);
    expect(() => selectTickets(fixtures.tickets, { ticketIds: ['nope'] })).toThrow();
  });
});

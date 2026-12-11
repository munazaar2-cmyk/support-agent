import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CompanyFixtureSchema,
  CustomersFileSchema,
  GoldenTicketFileSchema,
  GoldenTicketSchema,
  type CompanyFixture,
  type CustomerFixture,
  type GoldenTicket,
} from './schema.ts';

export const EVALS_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const FIXTURES_DIR = join(EVALS_ROOT, 'fixtures');
export const DOCS_DIR = join(FIXTURES_DIR, 'docs');
export const RESULTS_DIR = join(EVALS_ROOT, 'results');

export interface EvalFixtures {
  company: CompanyFixture;
  customers: Map<string, CustomerFixture>;
  tickets: GoldenTicket[];
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}

export async function loadFixtures(fixturesDir: string = FIXTURES_DIR): Promise<EvalFixtures> {
  const company = CompanyFixtureSchema.parse(await readJson(join(fixturesDir, 'company.json')));
  const customersRaw = CustomersFileSchema.parse(await readJson(join(fixturesDir, 'customers.json')));
  const customers = new Map<string, CustomerFixture>();
  for (const [key, customer] of Object.entries(customersRaw)) {
    if (customer.id !== key) {
      throw new Error(`customers.json key "${key}" does not match customer id "${customer.id}".`);
    }
    customers.set(key, customer);
  }

  const ticketsDir = join(fixturesDir, 'tickets');
  const files = (await readdir(ticketsDir)).filter(name => name.endsWith('.json')).sort();
  if (files.length === 0) {
    throw new Error(`No golden ticket files found in ${ticketsDir}.`);
  }
  const tickets: GoldenTicket[] = [];
  const seenIds = new Set<string>();
  for (const file of files) {
    const parsed = GoldenTicketFileSchema.parse(await readJson(join(ticketsDir, file)));
    if (seenIds.has(parsed.id)) {
      throw new Error(`Duplicate golden ticket id: ${parsed.id}.`);
    }
    seenIds.add(parsed.id);
    let customer: CustomerFixture | null = null;
    if (parsed.customerRef !== null) {
      const found = customers.get(parsed.customerRef);
      if (!found) {
        throw new Error(
          `Ticket ${parsed.id} references unknown customer "${parsed.customerRef}".`,
        );
      }
      customer = found;
    }
    tickets.push(GoldenTicketSchema.parse({ ...parsed, customer }));
  }
  return { company, customers, tickets };
}

export function selectTickets(
  tickets: readonly GoldenTicket[],
  filter: { limit?: number; category?: string; ticketIds?: readonly string[] },
): GoldenTicket[] {
  let selected = [...tickets];
  if (filter.ticketIds && filter.ticketIds.length > 0) {
    const wanted = new Set(filter.ticketIds);
    selected = selected.filter(ticket => wanted.has(ticket.id));
    const found = new Set(selected.map(ticket => ticket.id));
    const missing = filter.ticketIds.filter(id => !found.has(id));
    if (missing.length > 0) {
      throw new Error(`No golden ticket with id(s): ${missing.join(', ')}.`);
    }
  }
  if (filter.category) {
    selected = selected.filter(ticket => ticket.category === filter.category);
  }
  if (filter.limit !== undefined) {
    selected = selected.slice(0, filter.limit);
  }
  return selected;
}

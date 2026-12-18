import { listCustomers } from '@support-agent/db';
import { requireSession } from '../../../lib/auth.ts';
import { Card, EmptyState, PageHeader } from '../../../components/ui.tsx';
import { CustomerImport } from './customer-import.tsx';
import { CustomerRowEditor } from './customer-editor.tsx';

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireSession();
  const params = await searchParams;
  const q = typeof params.q === 'string' ? params.q : undefined;
  const customers = await listCustomers(ctx.tenantId, { q, limit: 200 });
  const canManage = ctx.role === 'admin' || ctx.role === 'owner';

  return (
    <>
      <PageHeader
        title="Customers"
        subtitle="Account facts the agent uses when deciding. Imported from your billing system."
      />

      {canManage ? <CustomerImport /> : null}

      <Card className="mt-6">
        <h2 className="mb-1 text-sm font-semibold">How identity works</h2>
        <p className="text-sm text-muted">
          The agent only sees account facts for customers it can verify — usually by matching the email
          on their message to a record here. Unverified visitors can still get help from your docs, but
          the agent will not look up accounts, propose refunds or change plans for them; it will ask them
          to verify first or hand off to your team.
        </p>
      </Card>

      <Card className="mt-6">
        <form method="get" action="/customers" className="mb-3 flex gap-2">
          <input
            name="q"
            defaultValue={q ?? ''}
            placeholder="Search ref, email or name"
            aria-label="Search customers"
            className="w-full max-w-sm rounded border border-line bg-bg px-2 py-1.5 text-sm"
          />
          <button type="submit" className="rounded bg-accent px-3 py-1.5 text-sm text-accent-fg">
            Search
          </button>
        </form>
        {customers.length === 0 ? (
          <EmptyState>No customers found.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="py-1">Ref</th>
                <th>Email</th>
                <th>Name</th>
                <th>Plan</th>
                <th>Status</th>
                <th>Paid</th>
                <th>Since pay</th>
                <th>Refunds</th>
                <th>Updated</th>
                {canManage ? <th /> : null}
              </tr>
            </thead>
            <tbody>
              {customers.map(c => (
                <CustomerRowEditor key={c.id} customer={c} canManage={canManage} />
              ))}
            </tbody>
          </table>
          </div>
        )}
      </Card>
    </>
  );
}

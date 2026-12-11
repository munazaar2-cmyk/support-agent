import { requireSession } from '../../../lib/auth.ts';
import { Card, PageHeader } from '../../../components/ui.tsx';

export default async function BillingPage() {
  await requireSession();
  return (
    <>
      <PageHeader title="Billing" subtitle="Billing is coming soon." />
      <Card className="max-w-lg">
        <p className="text-sm text-muted">
          One plan:{' '}
          <span className="font-medium text-fg">$99 per month, includes 100 resolved tickets</span>{' '}
          <span className="text-xs">(preview)</span>
        </p>
        <p className="mt-2 text-sm text-muted">
          Extra resolved tickets are $0.80 each. A 3-day free trial is included; there is no
          money-back guarantee. Billing is not yet connected — nothing is charged today.
        </p>
      </Card>
    </>
  );
}

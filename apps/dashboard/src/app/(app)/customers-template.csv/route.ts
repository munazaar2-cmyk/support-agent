const TEMPLATE = `customer_ref,email,display_name,plan_name,billing_interval,subscription_status,amount_paid_cents,last_payment_at,usage_level,prior_refund_count,retention_offer_state
acme-corp,owner@acme.com,Ada Lovelace,pro,monthly,active,9900,2025-01-15T00:00:00Z,low,0,none
`;

export function GET() {
  return new Response(TEMPLATE, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="customers-template.csv"',
    },
  });
}

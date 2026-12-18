import { withSystemClient, resetPool } from './pool.ts';
import { loadDbCliEnv } from './cli-env.ts';

loadDbCliEnv();

const run = await withSystemClient(async (c) => {
  const r = await c.query(
    `select r.id, r.ticket_id, r.status, r.tokens_in, r.tokens_out, r.model,
            r.created_at, r.output_diagnostics,
            t.subject, t.channel
     from app.runs r join app.tickets t
       on t.tenant_id = r.tenant_id and t.id = r.ticket_id
     where r.created_at > '2026-12-18' and t.channel = 'widget'
     order by r.created_at desc limit 3`,
  );
  return r.rows;
});
console.log('== recent widget runs ==');
for (const r of run) console.log(JSON.stringify(r));

if (run.length > 0) {
  const calls = await withSystemClient(async (c) => {
    const r = await c.query(
      `select tool, status, duration_ms, left(input::text, 300) as input_head,
              left(output::text, 500) as output_head
       from app.tool_calls where run_id = $1 order by created_at`,
      [run[0].id],
    );
    return r.rows;
  });
  console.log(`== tool_calls for run ${run[0].id} ==`);
  for (const r of calls) console.log(JSON.stringify(r));
}

const msgs = await withSystemClient(async (c) => {
  const r = await c.query(
    `select count(*) as n, sum(length(body)) as chars
     from app.messages where ticket_id = $1 and role = 'customer'`,
    [run[0]?.ticket_id],
  );
  return r.rows;
});
console.log('== customer messages on that ticket ==', JSON.stringify(msgs));

await resetPool();

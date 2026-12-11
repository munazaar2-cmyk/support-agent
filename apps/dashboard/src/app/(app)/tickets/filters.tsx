export function TicketFilters({
  current,
}: {
  current: { status?: string; tag?: string; channel?: string; q?: string };
}) {
  return (
    <form method="get" action="/tickets" className="mb-4 flex flex-wrap items-end gap-3">
      <label className="text-sm">
        Search
        <input
          type="search"
          name="q"
          defaultValue={current.q ?? ''}
          placeholder="Subject, customer, ref"
          className="mt-1 block rounded border border-line bg-bg px-2 py-1"
        />
      </label>
      <label className="text-sm">
        Status
        <select
          name="status"
          defaultValue={current.status ?? ''}
          className="mt-1 block rounded border border-line bg-bg px-2 py-1"
        >
          <option value="">All</option>
          {['open', 'waiting_approval', 'answered', 'resolved', 'handed_off'].map(s => (
            <option key={s} value={s}>
              {s.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm">
        Tag
        <select
          name="tag"
          defaultValue={current.tag ?? ''}
          className="mt-1 block rounded border border-line bg-bg px-2 py-1"
        >
          <option value="">All</option>
          {['churn_risk', 'feature_request', 'bug', 'none'].map(t => (
            <option key={t} value={t}>
              {t.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm">
        Channel
        <select
          name="channel"
          defaultValue={current.channel ?? ''}
          className="mt-1 block rounded border border-line bg-bg px-2 py-1"
        >
          <option value="">All</option>
          {['widget', 'email', 'api', 'dashboard'].map(ch => (
            <option key={ch} value={ch}>
              {ch}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="rounded bg-accent px-3 py-1.5 text-sm text-accent-fg">
        Filter
      </button>
    </form>
  );
}

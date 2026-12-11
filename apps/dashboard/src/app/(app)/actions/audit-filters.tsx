export function AuditFilters({ actor, event }: { actor?: string; event?: string }) {
  return (
    <form method="get" action="/actions" className="mb-3 flex flex-wrap items-end gap-2 text-sm">
      <input type="hidden" name="tab" value="audit" />
      <label className="text-xs">
        Actor contains
        <input
          name="actor"
          defaultValue={actor ?? ''}
          className="mt-1 block rounded border border-line bg-bg px-2 py-1"
          placeholder="human:… or agent"
        />
      </label>
      <label className="text-xs">
        Event contains
        <input
          name="event"
          defaultValue={event ?? ''}
          className="mt-1 block rounded border border-line bg-bg px-2 py-1"
          placeholder="reply_approved"
        />
      </label>
      <button type="submit" className="rounded bg-accent px-3 py-1.5 text-accent-fg">
        Filter
      </button>
    </form>
  );
}

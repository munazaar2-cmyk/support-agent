import Link from 'next/link';
import type { TicketListItem } from '@support-agent/db';
import { Badge, statusTone } from './ui.tsx';
import { formatDateTime } from '../lib/format.ts';

export function TicketTable({ items }: { items: TicketListItem[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-card shadow-sm">
      <table className="w-full text-sm">
        <thead className="bg-card text-left text-xs text-muted">
          <tr>
            <th className="px-3 py-2">Subject</th>
            <th className="px-3 py-2">Customer</th>
            <th className="px-3 py-2">Status</th>
            <th className="px-3 py-2">Tag</th>
            <th className="px-3 py-2">Channel</th>
            <th className="px-3 py-2">Last activity</th>
          </tr>
        </thead>
        <tbody>
          {items.map(t => (
            <tr key={t.id} className="border-t border-line">
              <td className="px-3 py-2">
                <Link href={`/tickets/${t.id}`} className="text-accent hover:underline">
                  {t.subject}
                </Link>
              </td>
              <td className="px-3 py-2">
                {t.customerDisplayName ?? t.customerEmail}
              </td>
              <td className="px-3 py-2">
                <Badge tone={statusTone(t.status)}>{t.status.replace(/_/g, ' ')}</Badge>
              </td>
              <td className="px-3 py-2">{t.tag.replace(/_/g, ' ')}</td>
              <td className="px-3 py-2">{t.channel}</td>
              <td className="px-3 py-2 text-muted">{formatDateTime(t.lastActivityAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

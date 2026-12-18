import type { ComponentProps, ReactNode } from 'react';

export function Card({
  children,
  className = '',
  ...rest
}: { children: ReactNode; className?: string } & Omit<ComponentProps<'div'>, 'children' | 'className'>) {
  return (
    <div className={`rounded-xl border border-line bg-card p-4 shadow-sm ${className}`} {...rest}>
      {children}
    </div>
  );
}

const badgeTones: Record<string, string> = {
  green: 'bg-success/15 text-success',
  red: 'bg-danger/15 text-danger',
  amber: 'bg-warn/15 text-warn',
  blue: 'bg-accent/15 text-accent',
  gray: 'bg-muted/15 text-muted',
};

export function Badge({ tone = 'gray', children }: { tone?: keyof typeof badgeTones; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-medium ${badgeTones[tone]}`}>
      {children}
    </span>
  );
}

export function statusTone(status: string): keyof typeof badgeTones {
  switch (status) {
    case 'executed':
    case 'resolved':
    case 'answered':
    case 'sent':
    case 'active':
    case 'completed':
    case 'done':
      return 'green';
    case 'queued':
      return 'blue';
    case 'proposed':
    case 'pending_approval':
    case 'waiting_approval':
    case 'approved':
    case 'running':
    case 'open':
      return 'amber';
    case 'rejected':
    case 'failed':
    case 'handed_off':
      return 'red';
    default:
      return 'gray';
  }
}

export function PageHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-6">
      <h1 className="text-2xl font-semibold [overflow-wrap:anywhere]">{title}</h1>
      {subtitle ? <p className="mt-1 text-sm text-muted [overflow-wrap:anywhere]">{subtitle}</p> : null}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-line p-8 text-center text-sm text-muted">
      {children}
    </div>
  );
}

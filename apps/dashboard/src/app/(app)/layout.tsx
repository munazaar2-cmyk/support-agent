import Link from 'next/link';
import { cookies } from 'next/headers';
import { isPlatformAdmin, pendingAccessRequestCount } from '@support-agent/db';
import { requireSession } from '../../lib/auth.ts';
import { signOutAction, switchTenantAction } from './actions.ts';
import { permissionsForRole, type Permission } from '@support-agent/core';

const NAV: { href: string; label: string; permission: Permission }[] = [
  { href: '/approvals', label: 'Approvals', permission: 'approvals.read' },
  { href: '/tickets', label: 'Tickets', permission: 'tickets.read' },
  { href: '/policy', label: 'Policy', permission: 'policy.read' },
  { href: '/autonomy', label: 'Autonomy', permission: 'autonomy.read' },
  { href: '/actions', label: 'Action log', permission: 'audit.read' },
  { href: '/docs', label: 'Docs', permission: 'docs.read' },
  { href: '/customers', label: 'Customers', permission: 'customers.read' },
  { href: '/channels', label: 'Channels', permission: 'channels.read' },
  { href: '/api-keys', label: 'API and MCP', permission: 'keys.read' },
  { href: '/billing', label: 'Billing', permission: 'billing.view' },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireSession();
  const perms = new Set(permissionsForRole(ctx.role));
  const store = await cookies();
  const currentTenant = store.get('sa_tenant')?.value ?? ctx.tenantId;
  const platformAdmin = await isPlatformAdmin(ctx.user.id);
  const pendingCount = platformAdmin
    ? await pendingAccessRequestCount(ctx.user.id)
    : 0;

  return (
    <div className="flex min-h-screen">
      <aside className="flex w-52 shrink-0 flex-col border-r border-line bg-card">
        <div className="border-b border-line p-4">
          <div className="text-sm font-semibold">Support Agent</div>
          {ctx.memberships.length > 1 ? (
            <form action={switchTenantAction} className="mt-2">
              <label htmlFor="tenant-switch" className="sr-only">
                Workspace
              </label>
              <div className="flex gap-1">
                <select
                  id="tenant-switch"
                  name="tenantId"
                  defaultValue={currentTenant}
                  className="w-full rounded border border-line bg-bg px-2 py-1 text-xs"
                >
                  {ctx.memberships.map(m => (
                    <option key={m.tenantId} value={m.tenantId}>
                      {m.tenantId.slice(0, 8)}… ({m.role})
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="rounded border border-line px-2 py-1 text-xs hover:bg-bg"
                >
                  Switch
                </button>
              </div>
            </form>
          ) : (
            <div className="mt-1 text-xs text-muted">
              {ctx.tenantId.slice(0, 8)}… · {ctx.role}
            </div>
          )}
        </div>
        <nav className="flex-1 space-y-1 p-2" aria-label="Main">
          {NAV.filter(item => perms.has(item.permission)).map(item => (
            <Link
              key={item.href}
              href={item.href}
              className="block rounded px-3 py-2 text-sm text-fg hover:bg-bg"
            >
              {item.label}
            </Link>
          ))}
          {platformAdmin ? (
            <Link
              href="/access-requests"
              className="flex items-center justify-between rounded px-3 py-2 text-sm text-fg hover:bg-bg"
            >
              Access requests
              {pendingCount > 0 ? (
                <span className="rounded-full bg-accent px-2 py-0.5 text-xs text-accent-fg">
                  {pendingCount}
                </span>
              ) : null}
            </Link>
          ) : null}
        </nav>
        <div className="border-t border-line p-3">
          <div className="truncate text-xs text-muted">{ctx.user.email}</div>
          <form action={signOutAction} className="mt-2">
            <button type="submit" className="text-xs text-accent hover:underline">
              Sign out
            </button>
          </form>
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-6">{children}</main>
    </div>
  );
}

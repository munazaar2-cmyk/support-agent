import Link from 'next/link';
import { cookies } from 'next/headers';
import { isPlatformAdmin, pendingAccessRequestCount } from '@support-agent/db';
import { requireSession } from '../../lib/auth.ts';
import { PRODUCT_NAME } from '../../lib/product.ts';
import { signOutAction, switchTenantAction } from './actions.ts';
import { permissionsForRole, type Permission } from '@support-agent/core';
import { MobileNav, NavLinks } from '../../components/nav-links.tsx';

const NAV: { href: string; label: string; permission: Permission }[] = [
  { href: '/overview', label: 'Overview', permission: 'tickets.read' },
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
  const items = NAV.filter(item => perms.has(item.permission)).map(({ href, label }) => ({
    href,
    label,
  }));

  return (
    <div className="flex min-h-screen">
      <aside className="hidden w-56 shrink-0 flex-col border-r border-line bg-card lg:flex">
        <div className="border-b border-line px-4 py-4">
          <Link href="/overview" className="flex items-center gap-2.5">
            <span
              aria-hidden
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-sm font-bold text-accent-fg"
            >
              Q
            </span>
            <span className="text-[15px] font-semibold tracking-tight">{PRODUCT_NAME}</span>
          </Link>
          {ctx.memberships.length > 1 ? (
            <form action={switchTenantAction} className="mt-3">
              <label htmlFor="tenant-switch" className="sr-only">
                Workspace
              </label>
              <div className="flex gap-1">
                <select
                  id="tenant-switch"
                  name="tenantId"
                  defaultValue={currentTenant}
                  className="w-full rounded-md border border-line bg-bg px-2 py-1.5 text-xs"
                >
                  {ctx.memberships.map(m => (
                    <option key={m.tenantId} value={m.tenantId}>
                      {m.tenantId.slice(0, 8)}… ({m.role})
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="rounded-md border border-line px-2 py-1.5 text-xs hover:bg-bg"
                >
                  Switch
                </button>
              </div>
            </form>
          ) : (
            <div className="mt-2 text-xs text-muted">
              {ctx.tenantId.slice(0, 8)}… · {ctx.role}
            </div>
          )}
        </div>
        <NavLinks items={items} platformAdmin={platformAdmin} pendingCount={pendingCount} />
        <div className="border-t border-line p-3">
          <div className="truncate text-xs text-muted">{ctx.user.email}</div>
          <form action={signOutAction} className="mt-2">
            <button type="submit" className="text-xs text-accent hover:underline">
              Sign out
            </button>
          </form>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <MobileNav
          items={items}
          platformAdmin={platformAdmin}
          pendingCount={pendingCount}
          footer={
            <div className="mt-2 border-t border-line px-3 pt-3">
              <div className="truncate text-xs text-muted">{ctx.user.email}</div>
              <form action={signOutAction} className="mt-2">
                <button type="submit" className="text-xs text-accent hover:underline">
                  Sign out
                </button>
              </form>
            </div>
          }
        />
        <main className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}

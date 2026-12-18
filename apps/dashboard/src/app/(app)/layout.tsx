import Link from 'next/link';
import { cookies } from 'next/headers';
import {
  getTenantLaunchStatus,
  getTenantProfile,
  isPlatformAdmin,
  listPendingApprovals,
  pendingAccessRequestCount,
} from '@support-agent/db';
import { requireSession } from '../../lib/auth.ts';
import { PRODUCT_NAME } from '../../lib/product.ts';
import { signOutAction, switchTenantAction } from './actions.ts';
import { permissionsForRole, type Permission } from '@support-agent/core';
import { MobileNav, NavLinks, type NavGroup } from '../../components/nav-links.tsx';
import { UserMenu } from '../../components/user-menu.tsx';

interface NavEntry {
  href: string;
  label: string;
  permission: Permission;
}

const NAV_GROUPS: { label: string; entries: NavEntry[] }[] = [
  {
    label: 'Work',
    entries: [
      { href: '/overview', label: 'Home', permission: 'tickets.read' },
      { href: '/approvals', label: 'Approvals', permission: 'approvals.read' },
      { href: '/tickets', label: 'Tickets', permission: 'tickets.read' },
    ],
  },
  {
    label: 'Knowledge',
    entries: [
      { href: '/docs', label: 'Docs', permission: 'docs.read' },
      { href: '/policy', label: 'Policy', permission: 'policy.read' },
      { href: '/customers', label: 'Customers', permission: 'customers.read' },
    ],
  },
  {
    label: 'Controls',
    entries: [
      { href: '/autonomy', label: 'Autonomy', permission: 'autonomy.read' },
      { href: '/channels', label: 'Channels', permission: 'channels.read' },
    ],
  },
  {
    label: 'Developers',
    entries: [
      { href: '/api-keys', label: 'API keys', permission: 'keys.read' },
      { href: '/actions', label: 'Audit log', permission: 'audit.read' },
    ],
  },
  {
    label: 'Account',
    entries: [{ href: '/settings', label: 'Settings', permission: 'tickets.read' }],
  },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireSession();
  const perms = new Set(permissionsForRole(ctx.role));
  const store = await cookies();
  const currentTenant = store.get('sa_tenant')?.value ?? ctx.tenantId;
  const platformAdmin = await isPlatformAdmin(ctx.user.id);

  const [profile, launchStatus, pendingApprovals, pendingAccess] = await Promise.all([
    getTenantProfile(currentTenant).catch(() => null),
    getTenantLaunchStatus(currentTenant).catch(() => 'draft' as const),
    listPendingApprovals(currentTenant).catch(() => []),
    platformAdmin ? pendingAccessRequestCount(ctx.user.id) : Promise.resolve(0),
  ]);

  const groups: NavGroup[] = NAV_GROUPS.map(group => ({
    label: group.label,
    items: group.entries
      .filter(entry => perms.has(entry.permission))
      .map(entry => ({
        href: entry.href,
        label: entry.label,
        badge:
          entry.href === '/approvals'
            ? pendingApprovals.length
            : entry.href === '/access-requests'
              ? pendingAccess
              : undefined,
      })),
  })).filter(group => group.items.length > 0);

  if (platformAdmin) {
    groups.push({
      label: 'Platform',
      items: [{ href: '/access-requests', label: 'Access requests', badge: pendingAccess }],
    });
  }

  const footer = (
    <div className="mt-2 border-t border-line px-3 pt-3">
      <div className="truncate text-xs text-muted">{ctx.user.email}</div>
      <form action={signOutAction} className="mt-2">
        <button type="submit" className="text-xs text-accent hover:underline">
          Sign out
        </button>
      </form>
    </div>
  );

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
        <NavLinks groups={groups} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-line bg-card px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="truncate text-sm font-semibold">{profile?.name ?? 'Workspace'}</span>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                launchStatus === 'live'
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
              }`}
            >
              {launchStatus === 'live' ? 'Live' : 'Draft'}
            </span>
          </div>
          <UserMenu
            email={ctx.user.email ?? ''}
            signOut={
              <form action={signOutAction}>
                <button type="submit" className="w-full rounded-md px-2 py-1.5 text-left text-sm text-fg/80 hover:bg-bg">
                  Sign out
                </button>
              </form>
            }
          />
        </header>
        <MobileNav groups={groups} footer={footer} />
        <main className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}

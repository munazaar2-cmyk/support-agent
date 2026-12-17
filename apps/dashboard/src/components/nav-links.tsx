'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';

export interface NavItem {
  href: string;
  label: string;
  badge?: number;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavGroups({
  groups,
  footer,
}: {
  groups: NavGroup[];
  footer?: ReactNode;
}) {
  const pathname = usePathname();
  return (
    <>
      {groups.map(group => (
        <div key={group.label} className="pt-4 first:pt-1">
          <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">
            {group.label}
          </div>
          <div className="space-y-0.5">
            {group.items.map(item => {
              const active = isActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`flex items-center justify-between rounded-md px-3 py-2 text-sm transition-colors ${
                    active
                      ? 'bg-accent/10 font-medium text-accent'
                      : 'text-fg/80 hover:bg-bg hover:text-fg'
                  }`}
                >
                  {item.label}
                  {item.badge !== undefined && item.badge > 0 ? (
                    <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-accent-fg">
                      {item.badge}
                    </span>
                  ) : null}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
      {footer}
    </>
  );
}

export function NavLinks({ groups }: { groups: NavGroup[] }) {
  return (
    <nav className="flex-1 overflow-y-auto p-3" aria-label="Main">
      <NavGroups groups={groups} />
    </nav>
  );
}

export function MobileNav({
  groups,
  footer,
}: {
  groups: NavGroup[];
  footer?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  useEffect(() => {
    setOpen(false);
  }, [pathname]);
  return (
    <div className="border-b border-line bg-card lg:hidden">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="mobile-nav"
        onClick={() => setOpen(o => !o)}
        className="flex w-full items-center justify-between px-4 py-3 text-sm font-medium"
      >
        Menu
        <span aria-hidden className="text-muted">
          {open ? '▲' : '▼'}
        </span>
      </button>
      {open ? (
        <nav
          id="mobile-nav"
          aria-label="Main"
          className="max-h-[70vh] overflow-y-auto px-3 pb-3"
        >
          <NavGroups groups={groups} footer={footer} />
        </nav>
      ) : null}
    </div>
  );
}

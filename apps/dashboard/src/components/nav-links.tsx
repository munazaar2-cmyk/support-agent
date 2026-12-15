'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';

export interface NavItem {
  href: string;
  label: string;
}

function NavItems({
  items,
  platformAdmin = false,
  pendingCount = 0,
}: {
  items: NavItem[];
  platformAdmin?: boolean;
  pendingCount?: number;
}) {
  const pathname = usePathname();
  const all: NavItem[] = platformAdmin
    ? [...items, { href: '/access-requests', label: 'Access requests' }]
    : items;
  return (
    <>
      {all.map(item => {
        const active =
          item.href === '/access-requests'
            ? pathname.startsWith('/access-requests')
            : pathname === item.href || pathname.startsWith(`${item.href}/`);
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
            {item.href === '/access-requests' && pendingCount > 0 ? (
              <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-accent-fg">
                {pendingCount}
              </span>
            ) : null}
          </Link>
        );
      })}
    </>
  );
}

export function NavLinks({
  items,
  platformAdmin = false,
  pendingCount = 0,
}: {
  items: NavItem[];
  platformAdmin?: boolean;
  pendingCount?: number;
}) {
  return (
    <nav className="flex-1 space-y-0.5 overflow-y-auto p-3" aria-label="Main">
      <NavItems items={items} platformAdmin={platformAdmin} pendingCount={pendingCount} />
    </nav>
  );
}

export function MobileNav({
  items,
  platformAdmin = false,
  pendingCount = 0,
  footer,
}: {
  items: NavItem[];
  platformAdmin?: boolean;
  pendingCount?: number;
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
          className="max-h-[70vh] space-y-0.5 overflow-y-auto px-3 pb-3"
        >
          <NavItems items={items} platformAdmin={platformAdmin} pendingCount={pendingCount} />
          {footer}
        </nav>
      ) : null}
    </div>
  );
}

'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export interface NavItem {
  href: string;
  label: string;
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
  const pathname = usePathname();
  const all: NavItem[] = platformAdmin
    ? [...items, { href: '/access-requests', label: 'Access requests' }]
    : items;
  return (
    <nav className="flex-1 space-y-0.5 overflow-y-auto p-3" aria-label="Main">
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
    </nav>
  );
}

'use client';

import { ChevronDown, LogOut, Settings, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ThemeSelector } from '@/components/theme/theme-provider';
import { useAuthSession, useLogoutMutation } from '@/features/auth/use-auth';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';

const ROLE_LABEL = { OWNER: 'Owner', ADMIN: 'Admin', MEMBER: 'Member', VIEWER: 'Viewer' } as const;

/** Account menu: identity, workspace role, settings, theme and sign out. */
export function UserMenu({ showAdminLink = false }: Readonly<{ showAdminLink?: boolean }>) {
  const { data: user } = useAuthSession();
  const logout = useLogoutMutation();
  const { role } = useActiveWorkspace();
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onClick = (event: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  if (!user) return null;
  const label = user.name || user.email;

  return (
    <div ref={wrapperRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-outline bg-surface px-2.5 text-body-sm font-medium text-on-surface hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary pointer-coarse:min-h-[44px]"
      >
        <span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full bg-primary-container text-caption font-bold uppercase text-on-primary-container">
          {label.charAt(0)}
        </span>
        <span className="hidden max-w-[10rem] truncate sm:inline">{label}</span>
        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="sr-only">Account menu</span>
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-40 mt-2 w-64 rounded-xl border border-outline bg-surface p-2 shadow-lg">
          <div className="border-b border-outline-subtle px-2 pb-2">
            <p className="truncate text-body-sm font-semibold text-on-surface">{label}</p>
            <p className="truncate text-caption text-on-surface-muted">{user.email}</p>
            {role && (
              <p className="mt-1 text-caption text-on-surface-muted">
                Workspace role: <span className="font-semibold text-on-surface-subtle">{ROLE_LABEL[role]}</span>
              </p>
            )}
          </div>
          <div className="py-1">
            <Link role="menuitem" href="/dashboard/settings" onClick={() => setOpen(false)} className="flex min-h-10 items-center gap-2 rounded-lg px-2 text-body-sm hover:bg-surface-muted">
              <Settings className="h-4 w-4" aria-hidden="true" /> Settings
            </Link>
            {showAdminLink && user.platformRole === 'ADMIN' && (
              <Link role="menuitem" href="/admin" onClick={() => setOpen(false)} className="flex min-h-10 items-center gap-2 rounded-lg px-2 text-body-sm text-primary hover:bg-surface-muted">
                <ShieldAlert className="h-4 w-4" aria-hidden="true" /> Admin Console
              </Link>
            )}
            <div className="flex items-center justify-between px-2 py-1 text-body-sm text-on-surface-subtle">
              <span>Theme</span>
              <ThemeSelector />
            </div>
            <p className="px-2 py-1 text-caption text-on-surface-muted">
              Quick search: <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>K</kbd>
            </p>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => logout.mutate()}
            disabled={logout.isPending}
            className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-body-sm font-medium text-on-surface-subtle hover:bg-surface-muted"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" /> {logout.isPending ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      )}
    </div>
  );
}

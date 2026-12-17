'use client';

import { Menu, X } from 'lucide-react';
import { SendoraLogoMark } from '@/components/brand/sendora-logo';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { getButtonClassName } from '@/components/ui/button';
import { ThemeSelector } from '@/components/theme/theme-provider';
import { useAuthSession } from '@/features/auth/use-auth';

export function PublicNavbar() {
  const pathname = usePathname();
  const { data: user } = useAuthSession();
  const [mobileOpen, setMobileOpen] = useState(false);
  const toggleButtonRef = useRef<HTMLButtonElement>(null);
  const isLoginPage = pathname === '/login';

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileOpen(false);
        toggleButtonRef.current?.focus();
      }
    };
    const handleResize = () => {
      if (window.innerWidth >= 1024) {
        setMobileOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [mobileOpen]);

  return (
    <header className="sticky top-0 z-30 border-b border-outline-subtle bg-surface/95 backdrop-blur">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-8">
        <Link
          href="/"
          className="flex min-h-[44px] items-center gap-2.5 text-on-surface hover:opacity-90"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-on-primary">
            <SendoraLogoMark className="h-5 w-5" />
          </span>
          <span className="font-display text-[18px] font-bold tracking-tight">
            Sendora
          </span>
        </Link>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-5 text-body font-medium text-on-surface-subtle lg:flex"
        >
          <Link
            href="/#how-it-works"
            className="inline-flex min-h-[44px] items-center rounded-lg px-2 transition-all active:scale-[0.98] active:bg-surface-muted hover:text-on-surface"
          >
            How It Works
          </Link>
          <Link
            href="/#checks-covered"
            className="inline-flex min-h-[44px] items-center rounded-lg px-2 transition-all active:scale-[0.98] active:bg-surface-muted hover:text-on-surface"
          >
            Checks Covered
          </Link>
          <Link
            href="/how-scoring-works"
            className={`inline-flex min-h-[44px] items-center rounded-lg px-2 transition-all active:scale-[0.98] active:bg-surface-muted hover:text-on-surface ${
              pathname === '/how-scoring-works' ? 'text-primary' : ''
            }`}
          >
            Scoring
          </Link>
          <Link
            href="/pricing"
            className={`inline-flex min-h-[44px] items-center rounded-lg px-2 transition-all active:scale-[0.98] active:bg-surface-muted hover:text-on-surface ${
              pathname === '/pricing' ? 'text-primary' : ''
            }`}
          >
            Plans
          </Link>
          <Link
            href="/#faq"
            className="inline-flex min-h-[44px] items-center rounded-lg px-2 transition-all active:scale-[0.98] active:bg-surface-muted hover:text-on-surface"
          >
            FAQ
          </Link>
        </nav>

        <div className="flex items-center gap-2.5">
          <ThemeSelector />
          {user ? (
            <Link
              href={user.platformRole === 'ADMIN' ? '/admin' : '/dashboard'}
              className={getButtonClassName('primary', 'sm', 'hidden sm:inline-flex')}
            >
              {user.platformRole === 'ADMIN' ? 'Admin Console' : 'Dashboard'}
            </Link>
          ) : (
            !isLoginPage && (
              <Link
                href="/login"
                className={getButtonClassName('primary', 'sm', 'hidden sm:inline-flex')}
              >
                Sign in
              </Link>
            )
          )}

          <button
            ref={toggleButtonRef}
            type="button"
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileOpen}
            aria-controls="mobile-public-nav"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="flex h-11 w-11 items-center justify-center rounded-lg border border-outline-subtle text-on-surface lg:hidden"
          >
            {mobileOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <nav
          id="mobile-public-nav"
          aria-label="Mobile"
          className="space-y-2 border-t border-outline-subtle bg-surface px-4 py-3 text-body font-medium lg:hidden"
        >
          <Link
            href="/#how-it-works"
            onClick={() => setMobileOpen(false)}
            className="flex min-h-[44px] items-center rounded-lg px-3 py-2 text-on-surface-subtle hover:bg-surface-subtle"
          >
            How It Works
          </Link>
          <Link
            href="/#checks-covered"
            onClick={() => setMobileOpen(false)}
            className="flex min-h-[44px] items-center rounded-lg px-3 py-2 text-on-surface-subtle hover:bg-surface-subtle"
          >
            Checks Covered
          </Link>
          <Link
            href="/how-scoring-works"
            onClick={() => setMobileOpen(false)}
            className="flex min-h-[44px] items-center rounded-lg px-3 py-2 text-on-surface-subtle hover:bg-surface-subtle"
          >
            Scoring
          </Link>
          <Link
            href="/pricing"
            onClick={() => setMobileOpen(false)}
            className="flex min-h-[44px] items-center rounded-lg px-3 py-2 text-on-surface-subtle hover:bg-surface-subtle"
          >
            Plans
          </Link>
          <Link
            href="/#faq"
            onClick={() => setMobileOpen(false)}
            className="flex min-h-[44px] items-center rounded-lg px-3 py-2 text-on-surface-subtle hover:bg-surface-subtle"
          >
            FAQ
          </Link>
          {user ? (
            <Link
              href={user.platformRole === 'ADMIN' ? '/admin' : '/dashboard'}
              onClick={() => setMobileOpen(false)}
              className="flex min-h-[44px] items-center rounded-lg px-3 py-2 font-semibold text-primary hover:bg-surface-subtle sm:hidden"
            >
              {user.platformRole === 'ADMIN' ? 'Admin Console' : 'Dashboard'}
            </Link>
          ) : (
            !isLoginPage && (
              <Link
                href="/login"
                onClick={() => setMobileOpen(false)}
                className="flex min-h-[44px] items-center rounded-lg px-3 py-2 font-semibold text-primary hover:bg-surface-subtle sm:hidden"
              >
                Sign in
              </Link>
            )
          )}
        </nav>
      )}
    </header>
  );
}

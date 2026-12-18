"use client";

import {
  ChevronDown,
  FileSearch,
  Gauge,
  Menu,
  Wrench,
  X,
} from "lucide-react";
import { SendoraLogoMark } from "@/components/brand/sendora-logo";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { getButtonClassName } from "@/components/ui/button";
import { ThemeSelector } from "@/components/theme/theme-provider";
import { useAuthSession } from "@/features/auth/use-auth";
import { getCsrfTokenFromCookie } from "@/lib/api/client";
import { cn } from "@/lib/utils/cn";

const FREE_TOOL_ITEMS = [
  {
    href: "/tools/email-header-analyzer",
    label: "Email Header Analyzer",
    description: "Inspect raw authentication & routing hops",
    icon: FileSearch,
  },
  {
    href: "/tools/record-generators",
    label: "DNS Record Generators",
    description: "Build valid SPF & DMARC records",
    icon: Wrench,
  },
  {
    href: "/how-scoring-works",
    label: "How Scoring Works",
    description: "See how Sendora grades domains",
    icon: Gauge,
  },
] as const;

function getNavLinkClass(active: boolean) {
  return cn(
    "inline-flex min-h-[38px] items-center rounded-md px-3 py-1.5 text-body-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
    active
      ? "font-semibold text-on-surface"
      : "font-medium text-on-surface-subtle hover:text-on-surface",
  );
}

function FreeToolsMenu({
  pathname,
  isActive,
}: Readonly<{
  pathname: string;
  isActive: boolean;
}>) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          getNavLinkClass(isActive || open),
          "cursor-pointer gap-1.5",
        )}
      >
        <span>Free Tools</span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 transition-transform duration-150",
            open && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Free Tools"
          className="absolute left-0 top-full mt-2 w-72 rounded-xl border border-outline-subtle bg-surface p-1.5 shadow-lg ring-1 ring-on-surface/5"
        >
          {FREE_TOOL_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                role="menuitem"
                onClick={() => setOpen(false)}
                className="flex items-start gap-3 rounded-lg px-3 py-2.5 text-on-surface transition-colors hover:bg-surface-subtle"
              >
                <span
                  className={cn(
                    "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-outline-subtle bg-surface",
                    active ? "text-primary" : "text-on-surface-subtle",
                  )}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <span className="block text-body-sm font-semibold leading-tight">
                    {item.label}
                  </span>
                  <span className="mt-0.5 block text-caption leading-snug text-on-surface-muted">
                    {item.description}
                  </span>
                </span>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MobilePublicNav({
  pathname,
  isLoginPage,
  userRole,
  onClose,
}: Readonly<{
  pathname: string;
  isLoginPage: boolean;
  userRole: string | null;
  onClose: () => void;
}>) {
  const authHref = userRole === "ADMIN" ? "/admin" : "/dashboard";
  const authLabel = userRole === "ADMIN" ? "Admin Console" : "Dashboard";

  return (
    <nav
      id="mobile-public-nav"
      aria-label="Mobile"
      className="space-y-1 border-t border-outline-subtle bg-surface px-4 py-4 text-body font-medium lg:hidden"
    >
      <Link
        href="/#how-it-works"
        onClick={onClose}
        className="flex min-h-[44px] items-center rounded-lg px-3 py-2 text-on-surface-subtle hover:bg-surface-subtle hover:text-on-surface"
      >
        How It Works
      </Link>
      <Link
        href="/done-for-you"
        onClick={onClose}
        className={cn(
          "flex min-h-[44px] items-center rounded-lg px-3 py-2",
          pathname === "/done-for-you"
            ? "bg-surface-subtle font-semibold text-on-surface"
            : "text-on-surface-subtle hover:bg-surface-subtle hover:text-on-surface",
        )}
      >
        Done for You
      </Link>
      <Link
        href="/pricing"
        onClick={onClose}
        className={cn(
          "flex min-h-[44px] items-center rounded-lg px-3 py-2",
          pathname === "/pricing"
            ? "bg-surface-subtle font-semibold text-on-surface"
            : "text-on-surface-subtle hover:bg-surface-subtle hover:text-on-surface",
        )}
      >
        Plans
      </Link>

      <div className="pt-2">
        <p className="px-3 pb-1 text-caption font-semibold uppercase tracking-[0.4px] text-on-surface-muted">
          Free Tools
        </p>
        {FREE_TOOL_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onClose}
              className={cn(
                "flex min-h-[44px] items-center gap-2.5 rounded-lg px-3 py-2 text-body-sm",
                active
                  ? "bg-surface-subtle font-semibold text-on-surface"
                  : "text-on-surface-subtle hover:bg-surface-subtle hover:text-on-surface",
              )}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </div>

      {userRole ? (
        <div className="mt-3 border-t border-outline-subtle pt-3 sm:hidden">
          <Link
            href={authHref}
            onClick={onClose}
            className={getButtonClassName("primary", "md", "w-full")}
          >
            {authLabel}
          </Link>
        </div>
      ) : (
        !isLoginPage && (
          <div className="mt-3 border-t border-outline-subtle pt-3 sm:hidden">
            <Link
              href="/login"
              onClick={onClose}
              className={getButtonClassName("primary", "md", "w-full")}
            >
              Sign in
            </Link>
          </div>
        )
      )}
    </nav>
  );
}

export function PublicNavbar() {
  const pathname = usePathname();
  // The CSRF cookie is set at sign-in and cleared at sign-out, so without it there is no session
  // to look up. Skipping the probe avoids a pointless 401 on every public page for visitors.
  const { data: user } = useAuthSession({
    enabled: getCsrfTokenFromCookie() !== null,
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const toggleButtonRef = useRef<HTMLButtonElement>(null);
  const isLoginPage = pathname === "/login";
  const isToolsActive =
    pathname.startsWith("/tools") || pathname === "/how-scoring-works";

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 8);
    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileOpen(false);
        toggleButtonRef.current?.focus();
      }
    };
    const handleResize = () => {
      if (window.innerWidth >= 1024) {
        setMobileOpen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleResize);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleResize);
    };
  }, [mobileOpen]);

  const authHref = user?.platformRole === "ADMIN" ? "/admin" : "/dashboard";
  const authLabel =
    user?.platformRole === "ADMIN" ? "Admin Console" : "Dashboard";

  return (
    <header
      className={cn(
        "sticky top-0 z-30 border-b backdrop-blur-md transition-[background-color,border-color,box-shadow] duration-200",
        scrolled
          ? "border-outline-subtle bg-surface/95 shadow-sm"
          : "border-outline-subtle/60 bg-surface/90",
      )}
    >
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-8">
        <Link
          href="/"
          className="flex min-h-[44px] shrink-0 items-center gap-2.5 text-on-surface transition-opacity hover:opacity-90"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-on-primary shadow-xs">
            <SendoraLogoMark className="h-5 w-5" />
          </span>
          <span className="font-display text-[18px] font-bold tracking-tight">
            Sendora
          </span>
        </Link>

        <nav aria-label="Primary" className="hidden items-center gap-1 lg:flex">
          <Link href="/#how-it-works" className={getNavLinkClass(false)}>
            How It Works
          </Link>
          <Link
            href="/done-for-you"
            className={getNavLinkClass(pathname === "/done-for-you")}
          >
            Done for You
          </Link>
          <Link
            href="/pricing"
            className={getNavLinkClass(pathname === "/pricing")}
          >
            Plans
          </Link>
          <FreeToolsMenu pathname={pathname} isActive={isToolsActive} />
        </nav>

        <div className="flex items-center gap-2">
          <ThemeSelector className="h-9 w-9 border-transparent bg-transparent text-on-surface-subtle hover:bg-surface-subtle hover:text-on-surface md:h-9 md:w-9" />
          {user ? (
            <Link
              href={authHref}
              className={getButtonClassName(
                "primary",
                "sm",
                "hidden sm:inline-flex",
              )}
            >
              {authLabel}
            </Link>
          ) : (
            !isLoginPage && (
              <Link
                href="/login"
                className={getButtonClassName(
                  "primary",
                  "sm",
                  "hidden sm:inline-flex",
                )}
              >
                Sign in
              </Link>
            )
          )}

          <button
            ref={toggleButtonRef}
            type="button"
            aria-label={mobileOpen ? "Close menu" : "Open menu"}
            aria-expanded={mobileOpen}
            aria-controls="mobile-public-nav"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="flex h-10 w-10 items-center justify-center rounded-lg border border-outline-subtle text-on-surface transition-colors hover:bg-surface-subtle lg:hidden"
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
        <MobilePublicNav
          pathname={pathname}
          isLoginPage={isLoginPage}
          userRole={user?.platformRole ?? null}
          onClose={() => setMobileOpen(false)}
        />
      )}
    </header>
  );
}

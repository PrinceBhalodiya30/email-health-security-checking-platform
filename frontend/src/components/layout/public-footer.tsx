import { Lock } from "lucide-react";
import { SendoraLogoMark } from "@/components/brand/sendora-logo";
import Link from "next/link";

export function PublicFooter() {
  // Same env var the legal pages use; the link only renders when a real address is configured.
  const contactEmail = process.env.NEXT_PUBLIC_LEGAL_CONTACT_EMAIL?.trim();
  return (
    <footer className="border-t border-outline-subtle bg-surface-subtle print:hidden">
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-8">
        <div className="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-3 lg:col-span-2">
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-body font-bold text-on-surface"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-on-primary">
                <SendoraLogoMark className="h-4 w-4" />
              </span>
              <span>Sendora</span>
            </Link>
            <p className="max-w-md text-body-sm leading-[20px] text-on-surface-muted">
              Email health and DNS security diagnostics for online sellers.
            </p>
            <div className="inline-flex items-center gap-2 text-caption text-on-surface-subtle">
              <Lock
                className="h-3.5 w-3.5 shrink-0 text-primary"
                aria-hidden="true"
              />
              <span>
                This check reads public DNS records only. It never changes your
                DNS settings.
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-2.5">
            <h2 className="text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
              Diagnostics
            </h2>
            <ul className="flex flex-col gap-2 text-body-sm">
              <li>
                <Link
                  href="/#hero-scanner"
                  className="text-on-surface-subtle hover:text-primary hover:underline"
                >
                  Check a domain
                </Link>
              </li>
              <li>
                <Link
                  href="/how-scoring-works"
                  className="text-on-surface-subtle hover:text-primary hover:underline"
                >
                  How scoring works
                </Link>
              </li>
              <li>
                <Link
                  href="/pricing"
                  className="text-on-surface-subtle hover:text-primary hover:underline"
                >
                  Plans
                </Link>
              </li>
              <li>
                <Link
                  href="/tools/record-generators"
                  className="text-on-surface-subtle hover:text-primary hover:underline"
                >
                  DNS record generators
                </Link>
              </li>
              <li>
                <Link
                  href="/tools/email-header-analyzer"
                  className="text-on-surface-subtle hover:text-primary hover:underline"
                >
                  Email header analyser
                </Link>
              </li>
              <li>
                <Link
                  href="/#faq"
                  className="text-on-surface-subtle hover:text-primary hover:underline"
                >
                  Frequently asked questions
                </Link>
              </li>
            </ul>
          </div>

          <div className="flex flex-col gap-2.5">
            <h2 className="text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
              Workspace
            </h2>
            <ul className="flex flex-col gap-2 text-body-sm">
              <li>
                <Link
                  href="/login"
                  className="text-on-surface-subtle hover:text-primary hover:underline"
                >
                  Sign in
                </Link>
              </li>
              <li>
                <Link
                  href="/dashboard"
                  className="text-on-surface-subtle hover:text-primary hover:underline"
                >
                  Dashboard
                </Link>
              </li>
              <li>
                <Link
                  href="/dashboard/domains"
                  className="text-on-surface-subtle hover:text-primary hover:underline"
                >
                  Managed domains
                </Link>
              </li>
              <li>
                {contactEmail ? (
                  <a
                    href={`mailto:${contactEmail}`}
                    className="text-on-surface-subtle hover:text-primary hover:underline"
                  >
                    Contact support
                  </a>
                ) : (
                  <Link
                    href="/#faq"
                    className="text-on-surface-subtle hover:text-primary hover:underline"
                  >
                    Help and FAQ
                  </Link>
                )}
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-outline-subtle pt-6 text-caption text-on-surface-muted">
          <span>Sendora — Email Health &amp; Security Platform</span>
          <nav aria-label="Legal" className="flex flex-wrap gap-x-4 gap-y-1">
            <Link
              href="/privacy"
              className="hover:text-primary hover:underline"
            >
              Privacy
            </Link>
            <Link href="/terms" className="hover:text-primary hover:underline">
              Terms
            </Link>
            <Link
              href="/cookies"
              className="hover:text-primary hover:underline"
            >
              Cookies
            </Link>
          </nav>
          <span>Read-only DNS &amp; RDAP diagnostics</span>
        </div>
      </div>
    </footer>
  );
}

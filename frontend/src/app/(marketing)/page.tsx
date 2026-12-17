import {
  BellRing,
  CheckCircle2,
  EyeOff,
  Lock,
  MailCheck,
  Server,
  ShieldAlert,
  Store,
} from "lucide-react";
import Link from "next/link";
import { PublicFooter } from "@/components/layout/public-footer";
import { PublicNavbar } from "@/components/layout/public-navbar";
import { getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ChecksCoverageGrid } from "@/features/marketing/components/checks-coverage-grid";
import { FreeVsAccount } from "@/features/marketing/components/free-vs-account";
import { LandingFaq } from "@/features/marketing/components/landing-faq";
import { DomainScanForm } from "@/features/scanner/components/domain-scan-form";

const PLATFORM_GROUPS = [
  { label: "Storefronts", platforms: ["Shopify", "WooCommerce"] },
  {
    label: "Email services",
    platforms: ["Klaviyo", "Mailchimp", "Google Workspace", "Microsoft 365"],
  },
  { label: "DNS providers", platforms: ["Cloudflare", "GoDaddy", "123 Reg"] },
];

export default function LandingPage() {
  return (
    <div className="flex min-h-screen flex-col bg-surface text-on-surface">
      <PublicNavbar />

      <main id="main-content" tabIndex={-1} className="outline-none flex-1">
        {/* 1. Hero & Domain Scanner */}
        <section
          id="hero-scanner"
          className="scroll-mt-[65px] bg-surface-subtle px-4 py-10 sm:px-8 sm:py-12"
        >
          <div className="mx-auto flex max-w-4xl flex-col items-center gap-5 text-center sm:gap-6">
            <h1 className="max-w-3xl text-balance text-[32px] font-bold leading-[38px] tracking-[-0.5px] text-on-surface sm:text-[48px] sm:leading-[54px] sm:tracking-[-0.75px]">
              Check your store&apos;s email security
            </h1>

            <p className="max-w-prose text-pretty text-h3 leading-[24px] text-on-surface-subtle sm:text-h3 sm:leading-[26px]">
              A free, read-only check for online sellers. See whether order
              confirmations risk landing in spam, whether scammers can fake
              emails from your domain, and how to fix it. No account required.
            </p>

            <div className="w-full">
              <DomainScanForm />
            </div>

            <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 pt-1 text-body-sm text-on-surface-muted">
              <span className="inline-flex items-center gap-1.5">
                <Server className="h-4 w-4 text-pass" aria-hidden="true" />
                Read-only DNS
              </span>
              <span className="inline-flex items-center gap-1.5">
                <EyeOff className="h-4 w-4 text-pass" aria-hidden="true" />
                Zero email content read
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Lock className="h-4 w-4 text-pass" aria-hidden="true" />
                Private token-protected report
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Store className="h-4 w-4 text-pass" aria-hidden="true" />
                Free UK seller check
              </span>
            </div>

            <Link
              href="/done-for-you"
              className="text-body-sm font-medium text-primary underline-offset-2 hover:underline"
            >
              Don&apos;t want to edit DNS yourself? See Done for You &rarr;
            </Link>
          </div>
        </section>

        {/* 5. 3-Step Journey Strip */}
        <section
          id="how-it-works"
          className="scroll-mt-[65px] border-y border-outline-subtle bg-surface px-4 py-16 sm:px-8"
        >
          <div className="mx-auto flex max-w-6xl flex-col gap-8">
            <h2 className="text-balance text-center text-[28px] font-bold tracking-[-0.25px] text-on-surface sm:text-[32px]">
              How It Works
            </h2>

            <div className="grid grid-cols-1 items-stretch gap-6 md:grid-cols-3">
              <Card
                variant="elevated"
                className="flex h-full flex-col justify-between gap-4"
              >
                <div className="flex flex-col gap-2">
                  <h3 className="text-[18px] font-semibold text-on-surface">
                    1. SCAN
                  </h3>
                  <p className="text-pretty text-body text-on-surface-subtle">
                    13 checks across email deliverability, domain security, and
                    HTTPS.
                  </p>
                </div>
                <span className="text-caption font-semibold text-primary">
                  No login required
                </span>
              </Card>

              <Card
                variant="elevated"
                className="flex h-full flex-col justify-between gap-4"
              >
                <div className="flex flex-col gap-2">
                  <h3 className="text-[18px] font-semibold text-on-surface">
                    2. FIX
                  </h3>
                  <p className="text-pretty text-body text-on-surface-subtle">
                    Plain-English steps and exact DNS records tailored to your
                    DNS host.
                  </p>
                </div>
                <span className="text-caption font-semibold text-primary">
                  Zero automatic DNS edits
                </span>
              </Card>

              <Card
                variant="elevated"
                className="flex h-full flex-col justify-between gap-4"
              >
                <div className="flex flex-col gap-2">
                  <h3 className="text-[18px] font-semibold text-on-surface">
                    3. PROTECT
                  </h3>
                  <p className="text-pretty text-body text-on-surface-subtle">
                    Save scan history and verify fixes over time. Add Protect
                    for ongoing monitoring.
                  </p>
                </div>
                <span className="text-caption font-semibold text-primary">
                  Evidence-backed scoring
                </span>
              </Card>
            </div>
          </div>
        </section>

        {/* 3. Interactive Sample Report Preview */}
        <section
          aria-label="Sample report preview"
          className="bg-surface-subtle px-4 py-16 sm:px-8"
        >
          <div className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-10 lg:grid-cols-12">
            <div className="flex flex-col gap-5 lg:col-span-5">
              <h2 className="text-balance text-[28px] font-bold leading-[36px] tracking-[-0.25px] text-on-surface sm:text-[32px] sm:leading-[40px]">
                Plain-English Answers, Not Raw DNS Jargon
              </h2>

              <ul className="flex flex-col gap-3 text-body text-on-surface-subtle">
                <li className="flex items-start gap-2.5">
                  <CheckCircle2
                    className="mt-0.5 h-5 w-5 shrink-0 text-pass"
                    aria-hidden="true"
                  />
                  <span>
                    Plain-English verdict at the top (&ldquo;Example report: two
                    items marked urgent&rdquo;)
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2
                    className="mt-0.5 h-5 w-5 shrink-0 text-pass"
                    aria-hidden="true"
                  />
                  <span>
                    Exact copy-paste DNS records + step-by-step guide for your
                    DNS host
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2
                    className="mt-0.5 h-5 w-5 shrink-0 text-pass"
                    aria-hidden="true"
                  />
                  <span>
                    Realistic &ldquo;What a scammer could send&rdquo; preview
                    when spoofing is possible
                  </span>
                </li>
              </ul>

              <div>
                <a
                  href="#hero-scanner"
                  className={getButtonClassName("secondary", "sm")}
                >
                  Run a live scan above →
                </a>
              </div>
            </div>

            <div className="flex flex-col gap-5 rounded-xl border border-outline-subtle bg-surface p-6 shadow-sm lg:col-span-7">
              <p className="self-start rounded-full bg-primary-container px-2.5 py-1 text-caption font-semibold uppercase tracking-wide text-on-primary-container">
                Illustrative example · not a live scan
              </p>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-subtle pb-4">
                <div className="flex items-center gap-2.5">
                  <span className="font-mono text-[18px] font-semibold text-on-surface">
                    example.com
                  </span>
                  <span className="rounded-full bg-pass-container px-2.5 py-0.5 text-caption font-semibold uppercase text-on-pass-container">
                    Complete
                  </span>
                </div>
                <span className="text-body-sm font-semibold tabular-nums text-on-surface">
                  Grade B • 82/100{" "}
                  <span className="font-normal text-on-surface-muted">
                    (illustrative)
                  </span>
                </span>
              </div>

              <p className="text-pretty text-body font-semibold text-on-surface">
                Example report: two items marked urgent
              </p>

              <div className="divide-y divide-outline-subtle border-y border-outline-subtle">
                <div className="flex items-center justify-between gap-3 bg-surface px-4 py-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="text-body-sm font-semibold text-on-surface">
                      DMARC
                    </span>
                    <span className="rounded-full bg-error-container px-2 py-0.5 text-caption font-semibold uppercase text-on-error-container">
                      Fail
                    </span>
                  </div>
                  <span className="truncate text-body-sm text-on-surface-muted">
                    No DMARC record found
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 bg-surface px-4 py-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="text-body-sm font-semibold text-on-surface">
                      SPF
                    </span>
                    <span className="rounded-full bg-pass-container px-2 py-0.5 text-caption font-semibold uppercase text-on-pass-container">
                      Pass
                    </span>
                  </div>
                  <span className="truncate text-body-sm text-on-surface-muted">
                    Shopify and Google Workspace authorised (7 of 10 lookups
                    used)
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3 bg-surface px-4 py-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="text-body-sm font-semibold text-on-surface">
                      DKIM
                    </span>
                    <span className="rounded-full bg-unassessed-container px-2 py-0.5 text-caption font-semibold uppercase text-on-unassessed-container">
                      Not Assessed
                    </span>
                  </div>
                  <span className="truncate text-body-sm text-on-surface-muted">
                    Custom selector in use
                  </span>
                </div>
              </div>

              <div className="flex flex-col gap-1.5 rounded-lg bg-warn-container p-3.5">
                <span className="text-caption font-semibold uppercase tracking-wide text-on-warn-container">
                  Example spoofed message (illustrative)
                </span>
                <p className="font-mono text-caption text-on-surface">
                  From: billing@example.com — Subject: Urgent: Update your order
                  payment details
                </p>
              </div>

              <div className="flex flex-col gap-1.5 rounded-lg bg-surface-subtle p-3.5">
                <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                  DNS record to add (Cloudflare)
                </span>
                <code className="overflow-x-auto font-mono text-caption text-on-surface">
                  TXT &nbsp; _dmarc &nbsp; v=DMARC1; p=none;
                  rua=mailto:dmarc@example.com
                </code>
              </div>
            </div>
          </div>
        </section>

        {/* 2. Supported Platforms Strip */}
        <section
          aria-label="Supported platforms"
          className="border-y border-outline-subtle bg-surface px-4 py-8 sm:px-8"
        >
          <div className="mx-auto flex max-w-6xl flex-col items-center gap-5 text-center">
            <div>
              <h2 className="text-balance text-[18px] font-semibold text-on-surface">
                Scan domains used with common seller platforms
              </h2>
              <p className="mt-1 text-pretty text-body-sm text-on-surface-muted">
                Enter a domain to check its public records. No platform login
                needed.
              </p>
            </div>
            <div className="grid w-full gap-5 sm:grid-cols-3">
              {PLATFORM_GROUPS.map((group) => (
                <div key={group.label} className="flex flex-col gap-2">
                  <h3 className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                    {group.label}
                  </h3>
                  <ul className="flex flex-wrap justify-center gap-2">
                    {group.platforms.map((platform) => (
                      <li
                        key={platform}
                        className="rounded-full border border-outline-subtle bg-surface-subtle px-3 py-1 text-caption font-semibold text-on-surface-subtle"
                      >
                        {platform}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 4. Why Store Owners Check Their Domain */}
        <section
          aria-label="Benefits for online sellers"
          className="bg-surface-subtle px-4 py-16 sm:px-8"
        >
          <div className="mx-auto flex max-w-6xl flex-col gap-10">
            <h2 className="text-balance mx-auto max-w-2xl text-center text-[28px] font-bold leading-[36px] tracking-[-0.25px] text-on-surface sm:text-[32px] sm:leading-[40px]">
              Protect order emails and keep your domain healthy
            </h2>

            <div className="grid grid-cols-1 items-stretch gap-6 md:grid-cols-3">
              <div className="flex h-full flex-col gap-3 border-t border-outline-subtle pt-5">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-container text-primary">
                    <ShieldAlert className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <h3 className="text-[18px] font-semibold text-on-surface">
                    Reduce payment-change impersonation
                  </h3>
                </div>
                <p className="text-pretty text-body text-on-surface-subtle">
                  SPF, DKIM, and DMARC records give receiving email services
                  rules they can use when assessing messages that claim to come
                  from your domain.
                </p>
              </div>

              <div className="flex h-full flex-col gap-3 border-t border-outline-subtle pt-5">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-container text-primary">
                    <MailCheck className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <h3 className="text-[18px] font-semibold text-on-surface">
                    Find issues affecting order emails
                  </h3>
                </div>
                <p className="text-pretty text-body text-on-surface-subtle">
                  Check sender-authentication and mail-routing records that help
                  reveal domain setup issues. The scan checks records; it does
                  not test inbox placement.
                </p>
              </div>

              <div className="flex h-full flex-col gap-3 border-t border-outline-subtle pt-5">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-container text-primary">
                    <BellRing className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <h3 className="text-[18px] font-semibold text-on-surface">
                    Catch domain issues early
                  </h3>
                </div>
                <p className="text-pretty text-body text-on-surface-subtle">
                  Review public signals such as registration expiry, mail
                  servers, and blocklists that can affect your domain&apos;s
                  email setup.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 6. Checks Coverage Grid */}
        <section
          id="checks-covered"
          className="scroll-mt-[65px] bg-surface px-4 py-16 sm:px-8"
        >
          <div className="mx-auto flex max-w-6xl flex-col gap-8">
            <div className="max-w-2xl">
              <h2 className="text-balance text-[28px] font-bold tracking-[-0.25px] text-on-surface sm:text-[32px]">
                Everything We Check for Your Store&apos;s Email &amp; Domain
                Health
              </h2>
              <p className="mt-2 text-pretty text-body text-on-surface-subtle">
                Every check reports real observed records and distinguishes
                failures from checks that could not be assessed.
              </p>
            </div>

            <ChecksCoverageGrid />

            <p className="text-pretty text-body-sm text-on-surface-muted">
              Every report also includes{" "}
              <strong className="font-medium text-on-surface-subtle">
                Domain Basics
              </strong>{" "}
              (web IPv4/IPv6 and nameserver hosting details) for quick context.
            </p>
          </div>
        </section>

        <FreeVsAccount />

        {/* 7. Plain-English FAQ Accordion */}
        <section
          id="faq"
          aria-label="Frequently asked questions"
          className="scroll-mt-[65px] border-t border-outline-subtle bg-surface px-4 py-16 sm:px-8"
        >
          <div className="mx-auto flex max-w-3xl flex-col gap-8">
            <h2 className="text-balance text-center text-[28px] font-bold tracking-[-0.25px] text-on-surface sm:text-[32px]">
              Frequently Asked Questions
            </h2>
            <LandingFaq />
          </div>
        </section>

        {/* 8. Bottom CTA Band */}
        <section
          aria-label="Call to action"
          className="border-t border-outline-subtle bg-primary-container/30 px-4 py-12 sm:px-8 sm:py-16"
        >
          <div className="mx-auto flex max-w-3xl flex-col items-center gap-5 text-center">
            <div>
              <h2 className="text-balance text-[28px] font-bold tracking-[-0.25px] text-on-surface sm:text-[32px]">
                Ready to check your store domain?
              </h2>
              <p className="mt-2 text-pretty text-body text-on-surface-subtle">
                Enter your domain to see the public email and security records.
              </p>
            </div>
            <div className="w-full">
              <DomainScanForm
                inputId="footer-store-domain-input"
                showQuickDomains={false}
              />
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <Link
                href="/login"
                className={getButtonClassName("secondary", "md")}
              >
                Sign in or create an account
              </Link>
            </div>
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}

"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { getButtonClassName } from "@/components/ui/button";
import { QuoteContactLink } from "@/features/done-for-you/components/quote-contact";
import { usePricing } from "@/features/billing/api/pricing.api";
import { formatMoney } from "@/features/billing/money";

interface Offer {
  id: string;
  name: string;
  tagline: string;
  /** Headline price, e.g. £9. */
  price: string;
  /** What the price is per, e.g. "per protected domain per month". */
  priceNote: string;
  billing: string;
  features: string[];
  notIncluded?: string[];
  highlight?: boolean;
}

/**
 * Feature lists mirror the backend entitlements (billing/domain/entitlements.ts). Prices and limits
 * come exclusively from GET /api/billing/pricing (GBP, configurable); nothing is hardcoded client-side.
 */
function buildOffers(
  unitMinor: number,
  dfyMinor: number,
  maxDomains: number,
  freeMaxDomains: number,
): Record<"free" | "doneForYou" | "protect", Offer> {
  const protectLimitNote = Number.isFinite(maxDomains)
    ? ` (up to ${maxDomains})`
    : "";

  return {
    free: {
      id: "free",
      name: "Free Check",
      tagline: "Self-service diagnosis and fixing for your email domains.",
      price: formatMoney(0),
      priceNote: "always free",
      billing: "No payment needed",
      features: [
        Number.isFinite(freeMaxDomains)
          ? `Save up to ${freeMaxDomains} domains per workspace`
          : "Save domains per workspace",
        "Manual scans, scores and shareable reports",
        "Fix Wizard, DNS instructions and record generators",
        "Cloudflare self-service and manual DMARC upload (up to 20/day per domain)",
      ],
      notIncluded: ["Recurring monitoring or automatic fake-email (DMARC) monitoring"],
    },
    doneForYou: {
      id: "done-for-you",
      name: "Done for You",
      tagline:
        "A one-time service where we implement the fixes for a domain you choose.",
      price: formatMoney(dfyMinor),
      priceNote: "one-time, per domain",
      billing: "Paid once per domain. Does not need a Protect subscription.",
      features: [
        "You choose the domain; we agree the fixes with you",
        "Up to 2 sending platforms, DMARC set up safely at p=none",
        "Typically 2 to 3 business days of our working time",
        "Completion report with before and after results",
      ],
      notIncluded: [
        "A third or further sending platform (we quote a fixed price first)",
        "Email hosting changes, templates, campaigns or blocklist removal",
        "Ongoing monitoring. That is Protect",
      ],
    },
    protect: {
      id: "protect",
      name: "Protect",
      tagline: "Ongoing protection for the domains you choose to protect.",
      price: formatMoney(unitMinor),
      priceNote: "per protected domain, per month",
      billing: `One subscription per workspace. The quantity matches your protected domains${protectLimitNote}.`,
      highlight: true,
      features: [
        "Scheduled monitoring",
        "Automatic fake-email (DMARC) monitoring",
        "Real email testing (live SPF, DKIM, DMARC & TLS checks)",
        "Ongoing look-alike website alerts",
        "Blocklist and domain expiry alerts",
        "Security alerts",
        "Score history and reports",
      ],
    },
  };
}

function FeatureList({ items }: Readonly<{ items: string[] }>) {
  return (
    <ul className="space-y-2.5">
      {items.map((item) => (
        <li
          key={item}
          className="flex items-start gap-2.5 text-body text-on-surface-subtle"
        >
          <Check
            className="mt-0.5 h-4 w-4 shrink-0 text-pass"
            aria-hidden="true"
          />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

function OfferCard({
  offer,
  children,
}: Readonly<{ offer: Offer; children: React.ReactNode }>) {
  return (
    <section
      aria-labelledby={`offer-${offer.id}`}
      className={`flex flex-col rounded-xl border p-6 lg:row-span-5 lg:grid lg:grid-rows-subgrid lg:gap-y-0 ${
        offer.highlight
          ? "border-primary/40 bg-primary-container/40"
          : "border-outline-subtle bg-surface"
      }`}
    >
      <div>
        <h2
          id={`offer-${offer.id}`}
          className="text-h3 font-semibold text-on-surface"
        >
          {offer.name}
        </h2>
        <p className="mt-1.5 text-body text-on-surface-muted">{offer.tagline}</p>
      </div>

      <p className="mt-5 flex flex-wrap items-baseline gap-x-2">
        {offer.price === "…" ? (
          <output
            aria-label="Loading price"
            className="inline-block h-8 w-20 animate-pulse rounded bg-surface-muted"
          />
        ) : (
          <span className="text-[32px] font-bold leading-none tabular-nums text-on-surface">
            {offer.price}
          </span>
        )}
        <span className="text-body-sm text-on-surface-muted">
          {offer.priceNote}
        </span>
      </p>

      <p className="mt-3 pb-5 text-body-sm font-semibold text-on-surface">
        {offer.billing}
      </p>

      <div className="flex flex-1 flex-col border-t border-outline-subtle/70 pt-5">
        <FeatureList items={offer.features} />
        {offer.notIncluded ? (
          <p className="mt-4 text-body-sm text-on-surface-muted">
            Not included: {offer.notIncluded.join("; ")}.
          </p>
        ) : null}
        {offer.id === "done-for-you" ? (
          <p className="mt-2 text-body-sm text-on-surface-muted">
            More than 2 sending platforms? <QuoteContactLink />
          </p>
        ) : null}
      </div>

      <div className="mt-auto pt-6 lg:mt-0">{children}</div>
    </section>
  );
}

export function PricingOffers({
  inDashboard = false,
}: Readonly<{ inDashboard?: boolean }> = {}) {
  const { pricing, loaded } = usePricing();
  const dfyUnavailable = loaded && !pricing.doneForYou.available;
  const protectUnavailable = loaded && !pricing.protect.available;
  const offers = buildOffers(
    pricing.protect.unitAmountMinor,
    pricing.doneForYou.amountMinor,
    pricing.protect.maxDomains,
    pricing.free.maxSavedDomains,
  );
  const FREE = offers.free;
  const DONE_FOR_YOU = offers.doneForYou;
  const PROTECT = offers.protect;
  return (
    <div className={inDashboard ? "w-full" : "mx-auto max-w-6xl px-4 sm:px-8"}>
      {!inDashboard && (
        <header className="mx-auto max-w-2xl text-center">
          <h1 className="text-[32px] font-bold tracking-[-0.25px] text-on-surface sm:text-[40px]">
            Scan. Fix. Protect.
          </h1>
          <p className="mt-3 text-body text-on-surface-subtle">
            Start free and fix your records yourself, or add ongoing protection
            for the domains that matter most.
          </p>
        </header>
      )}

      <div
        className={`${inDashboard ? "" : "mt-10"} grid gap-6 lg:grid-cols-3 lg:grid-rows-[auto_auto_auto_1fr_auto] lg:gap-y-0`}
      >
        <OfferCard offer={FREE}>
          <Link
            href={inDashboard ? "/dashboard/domains" : "/#hero-scanner"}
            className={getButtonClassName("secondary", "md", "w-full")}
          >
            {inDashboard ? "Manage domains" : "Scan a domain"}
          </Link>
          {!inDashboard && (
            <p className="mt-2 text-center text-caption text-on-surface-muted">
              or{" "}
              <Link
                href="/dashboard/domains"
                className="text-primary underline-offset-2 hover:underline"
              >
                save a domain
              </Link>{" "}
              to your workspace
            </p>
          )}
        </OfferCard>

        <OfferCard offer={DONE_FOR_YOU}>
          {dfyUnavailable ? (
            <p className="text-center text-body-sm text-on-surface-muted">
              Not open for orders yet.
            </p>
          ) : (
            <Link
              href={inDashboard ? "/dashboard/orders/new" : "/done-for-you"}
              className={getButtonClassName("secondary", "md", "w-full")}
            >
              {inDashboard ? "Order Done for You" : "Learn more and order"}
            </Link>
          )}
          {!dfyUnavailable && (
            <p className="mt-2 text-center text-caption text-on-surface-muted">
              {inDashboard
                ? "Choose a verified domain and confirm price before paying."
                : "Sign-in required. You confirm the domain and price before paying."}
            </p>
          )}
        </OfferCard>

        <OfferCard offer={PROTECT}>
          {protectUnavailable ? (
            <p className="text-center text-body-sm text-on-surface-muted">
              Protect subscriptions are not open yet.
            </p>
          ) : (
            <Link
              href="/dashboard/protected-domains"
              className={getButtonClassName("primary", "md", "w-full")}
            >
              Select domains and subscribe
            </Link>
          )}
          {!protectUnavailable && (
            <p className="mt-2 text-center text-caption text-on-surface-muted">
              {inDashboard
                ? "Pick your domains and confirm the price; Protect starts once payment is confirmed."
                : "Sign-in required. You choose the domains and confirm the price before paying, and Protect starts only once payment is confirmed."}
            </p>
          )}
        </OfferCard>
      </div>

      <section
        aria-labelledby="protected-domains-heading"
        className={`${inDashboard ? "mt-8 w-full" : "mx-auto mt-12 max-w-3xl"} rounded-xl border border-outline-subtle bg-surface p-6`}
      >
        <h2
          id="protected-domains-heading"
          className="text-h3 font-semibold text-on-surface"
        >
          Saved domains and protected domains are different
        </h2>
        <p className="mt-2 text-body text-on-surface-subtle">
          Saving a domain to your workspace is free, up to the workspace limit.
          Protect is billed only for the domains you choose to protect, and only
          the Workspace Owner can start, change or cancel the subscription. Free
          features, including your scan history and reports, stay available if
          protection ends. Prices are in GBP; any applicable tax is calculated
          at checkout.
        </p>
      </section>
    </div>
  );
}

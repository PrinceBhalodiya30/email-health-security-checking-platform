"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { getButtonClassName } from "@/components/ui/button";
import { usePricing } from "@/features/billing/api/pricing.api";
import { formatMoney } from "@/features/billing/money";

interface Tier {
  name: string;
  price: string;
  unit: string;
  summary: string;
  points: string[];
  href: string;
  cta: string;
  note?: string;
}

function List({ items }: Readonly<{ items: string[] }>) {
  return (
    <ul className="mt-4 space-y-2.5">
      {items.map((item) => (
        <li
          key={item}
          className="flex items-start gap-2.5 text-body-sm text-on-surface-subtle"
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

/** Three-step offer ladder (Free check, Done for You, Protect). Prices and availability come from the pricing API. */
export function FreeVsAccount() {
  const { pricing, loaded } = usePricing();
  const dfyClosed = loaded && !pricing.doneForYou.available;
  const protectClosed = loaded && !pricing.protect.available;

  const tiers: Tier[] = [
    {
      name: "Free check",
      price: formatMoney(0),
      unit: "no account needed",
      summary: "See what is wrong and how to fix it yourself.",
      points: [
        "Read-only SPF, DKIM and DMARC checks",
        "A private report link you can share",
        "Step-by-step fix guidance",
      ],
      href: "/#hero-scanner",
      cta: "Scan your domain",
      note: "No recurring monitoring or automated alerts.",
    },
    {
      name: "Done for You",
      price: formatMoney(pricing.doneForYou.amountMinor),
      unit: "one-time, per domain",
      summary: "We make the DNS fixes for you.",
      points: [
        "Up to 2 sending platforms",
        "Before and after scan",
        "Completion report to keep",
      ],
      href: "/done-for-you",
      cta: "See Done for You",
      note: dfyClosed ? "Not open for orders yet." : undefined,
    },
    {
      name: "Protect",
      price: formatMoney(pricing.protect.unitAmountMinor),
      unit: "per domain, per month",
      summary: "Ongoing monitoring so problems are caught early.",
      points: [
        "Regular re-scans",
        "Alerts when something changes",
        "DMARC report review",
      ],
      href: "/pricing",
      cta: "See plans",
      note: protectClosed ? "Not open for subscriptions yet." : undefined,
    },
  ];

  return (
    <section
      aria-labelledby="free-vs-account-heading"
      className="bg-surface-subtle px-4 py-16 sm:px-8"
    >
      <div className="mx-auto max-w-5xl">
        <h2
          id="free-vs-account-heading"
          className="text-center text-[28px] font-bold tracking-[-0.25px] text-on-surface sm:text-[32px]"
        >
          Scan it. Fix it. Keep it protected.
        </h2>
        <p className="mx-auto mt-2 max-w-2xl text-center text-body text-on-surface-subtle">
          Start free. Pay only if you want us to fix it or watch it for you.
          Prices are in GBP.
        </p>
        <div className="mt-8 grid gap-6 md:grid-cols-3">
          {tiers.map((t) => (
            <div
              key={t.name}
              className="flex flex-col rounded-xl border border-outline-subtle bg-surface p-6"
            >
              <h3 className="text-h3 font-semibold text-on-surface">
                {t.name}
              </h3>
              <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
                <span className="text-[32px] font-bold leading-none text-on-surface">
                  {t.price}
                </span>
                <span className="text-body-sm text-on-surface-muted">
                  {t.unit}
                </span>
              </p>
              <p className="mt-2 text-body-sm text-on-surface-muted">
                {t.summary}
              </p>
              <List items={t.points} />
              <div className="mt-auto pt-6">
                <Link
                  href={t.href}
                  className={getButtonClassName("secondary", "md", "w-full")}
                >
                  {t.cta}
                </Link>
                {t.note && (
                  <p className="mt-2 text-center text-caption text-on-surface-muted">
                    {t.note}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

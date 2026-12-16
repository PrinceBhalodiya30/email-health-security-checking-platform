"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { getButtonClassName } from "@/components/ui/button";
import { usePricing } from "@/features/billing/api/pricing.api";
import { formatMoney } from "@/features/billing/money";

const STEPS = [
  [
    "Choose a verified domain",
    "Pick the domain in your workspace that needs fixing. Ownership must be verified first.",
  ],
  [
    "Confirm scope and price",
    "You see exactly what is included and the one-time price before paying.",
  ],
  [
    "Pay securely with Stripe",
    "Your order is confirmed only after Stripe confirms the payment, never from the browser redirect.",
  ],
  [
    "We agree and make the fixes",
    "Our team records the fixes agreed with you and implements them. You can track progress at any time.",
  ],
  [
    "Get your completion report",
    "A before-and-after scan comparison and the list of fixes made, kept with your order.",
  ],
] as const;

const INCLUDED = [
  "Review of your latest scan results for the domain",
  "Implementation of the agreed SPF, DKIM, DMARC and related DNS fixes",
  "A before and after scan to show the change",
  "A completion report you can keep and share",
];

const NOT_INCLUDED = [
  "Ongoing monitoring or alerts (that is Protect, sold separately)",
  "Changes to domains you have not verified",
  "Guaranteed inbox placement or a specific score",
];

export function DoneForYouInfo() {
  const { pricing } = usePricing();
  const price = formatMoney(pricing.doneForYou.amountMinor);
  return (
    <div className="mx-auto max-w-4xl px-4 sm:px-8">
      <header className="max-w-2xl">
        <h1 className="text-[32px] font-bold tracking-[-0.25px] text-on-surface sm:text-[40px]">
          Done for You
        </h1>
        <p className="mt-3 text-body text-on-surface-subtle">
          Prefer not to edit DNS yourself? We implement the fixes for one domain
          and show you the result.
        </p>
        <p className="mt-5 flex flex-wrap items-baseline gap-x-2">
          <span className="text-[40px] font-bold leading-none text-on-surface">
            {price}
          </span>
          <span className="text-body text-on-surface-muted">
            one-time, per domain (GBP)
          </span>
        </p>
        <p className="mt-2 text-body-sm text-on-surface-muted">
          Works on its own: you do not need a Protect subscription. Any
          applicable tax is calculated at checkout.
        </p>
        <Link
          href="/dashboard/orders/new"
          className={getButtonClassName("primary", "lg", "mt-6")}
        >
          Order Done for You
        </Link>
        <p className="mt-2 text-caption text-on-surface-muted">
          Sign-in required. You choose the domain and confirm the price before
          you pay.
        </p>
      </header>

      <div className="mt-12 grid gap-6 md:grid-cols-2">
        <section
          aria-labelledby="dfy-included"
          className="rounded-xl border border-outline-subtle bg-surface p-6"
        >
          <h2
            id="dfy-included"
            className="text-h3 font-semibold text-on-surface"
          >
            What is included
          </h2>
          <ul className="mt-4 space-y-2.5">
            {INCLUDED.map((i) => (
              <li
                key={i}
                className="flex items-start gap-2.5 text-body text-on-surface-subtle"
              >
                <Check
                  className="mt-0.5 h-4 w-4 shrink-0 text-pass"
                  aria-hidden="true"
                />
                <span>{i}</span>
              </li>
            ))}
          </ul>
        </section>
        <section
          aria-labelledby="dfy-excluded"
          className="rounded-xl border border-outline-subtle bg-surface p-6"
        >
          <h2
            id="dfy-excluded"
            className="text-h3 font-semibold text-on-surface"
          >
            What is not included
          </h2>
          <ul className="mt-4 list-disc space-y-2.5 pl-5 text-body text-on-surface-subtle">
            {NOT_INCLUDED.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        </section>
      </div>

      <section aria-labelledby="dfy-how" className="mt-10">
        <h2 id="dfy-how" className="text-h3 font-semibold text-on-surface">
          How it works
        </h2>
        <ol className="mt-4 space-y-4">
          {STEPS.map(([title, text], i) => (
            <li key={title} className="flex gap-4">
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-container text-body-sm font-bold text-on-primary-container"
                aria-hidden="true"
              >
                {i + 1}
              </span>
              <div>
                <p className="font-semibold text-on-surface">{title}</p>
                <p className="text-body-sm text-on-surface-muted">{text}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <p className="mt-10 text-body-sm text-on-surface-muted">
        Refunds are handled case by case by our team; nothing is refunded
        automatically.
      </p>
    </div>
  );
}

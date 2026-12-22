"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button, getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { QuoteContactLink } from "@/features/done-for-you/components/quote-contact";
import type { PaginatedResponse } from "@/components/ui/pagination";
import { SkeletonRows } from "@/components/ui/skeleton";
import { usePricing } from "@/features/billing/api/pricing.api";
import { billingErrorMessage } from "@/features/billing/billing-errors";
import { billingPermission } from "@/features/billing/billing-state";
import { formatMoney } from "@/features/billing/money";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { apiRequest } from "@/lib/api/client";
import { isSafeCheckoutUrl } from "../order-labels";
import { DFY_MAX_PLATFORMS, DFY_PLATFORM_OPTIONS } from "../platform-options";
import { useCreateOrder } from "../use-done-for-you";

interface DomainRow {
  id: string;
  name: string;
  isVerified: boolean;
}

/** Domain selection, scope and price confirmation, then one-time Stripe Checkout. */
export function NewOrderFlow() {
  const { activeWorkspace } = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? "";
  const isOwner = billingPermission(activeWorkspace?.role ?? null) === "MANAGE";
  const { pricing, loaded: pricingLoaded } = usePricing();
  // Payments are unavailable until the API confirms a Done for You price (including provider).
  const paymentsUnavailable = !pricingLoaded || !pricing.doneForYou.available;
  const [otherName, setOtherName] = useState("");
  const [domainId, setDomainId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [authorised, setAuthorised] = useState(false);
  const [platforms, setPlatforms] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const create = useCreateOrder(workspaceId);

  const domains = useQuery({
    queryKey: ["dfy-domains", workspaceId],
    queryFn: () =>
      apiRequest<PaginatedResponse<DomainRow>>("/domains?page=1&limit=100"),
    enabled: Boolean(workspaceId),
  });
  const verified = (domains.data?.items ?? []).filter((d) => d.isVerified);
  const unverifiedCount = (domains.data?.items.length ?? 0) - verified.length;
  const price = formatMoney(pricing.doneForYou.amountMinor);

  useEffect(() => {
    const preset = new URLSearchParams(window.location.search).get("domainId");
    if (preset) setDomainId(preset);
  }, []);

  const selected = verified.find((d) => d.id === domainId);
  // A ?domainId= link to a domain that is not verified (or not in this workspace) must say so
  // instead of leaving a silently disabled button.
  const presetNotUsable = domainId !== "" && !domains.isLoading && !selected;
  const submit = () => {
    if (
      !selected ||
      !confirmed ||
      !authorised ||
      platforms.length === 0 ||
      (platforms.includes("OTHER") && !otherName.trim()) ||
      paymentsUnavailable ||
      create.isPending
    )
      return;
    setError(null);
    const input = {
      domainId: selected.id,
      platforms,
      ...(platforms.includes("OTHER")
        ? { otherPlatformName: otherName.trim() }
        : {}),
      authorisationAccepted: authorised,
    };
    create.mutate(input, {
      onSuccess: ({ checkoutUrl }) => {
        if (isSafeCheckoutUrl(checkoutUrl)) window.location.assign(checkoutUrl);
        else
          setError(
            "The payment provider returned an invalid checkout address.",
          );
      },
      onError: (err) => setError(billingErrorMessage(err)),
    });
  };

  const orderHeader = (
    <PageHeader
      title="Order Done for You"
      description="We implement the fixes for one domain. One-time payment, independent of Protect."
      breadcrumbs={[
        { label: "Orders", href: "/dashboard/orders" },
        { label: "New order" },
      ]}
    />
  );

  if (!activeWorkspace || domains.isLoading) {
    return (
      <div className="space-y-6">
        {orderHeader}
        <Card>
          <SkeletonRows rows={3} label="Loading domains" />
        </Card>
      </div>
    );
  }
  if (!isOwner) {
    return (
      <div className="space-y-6">
        {orderHeader}
        <Alert variant="info" title="Only the workspace owner can order">
          Done for You is billed to the workspace owner. Ask them to place the
          order, or switch to a workspace you own.
        </Alert>
      </div>
    );
  }
  if (domains.isError) {
    return (
      <div className="space-y-6">
        {orderHeader}
        <Alert variant="error" title="Domains unavailable">
          We could not load your domains. Please try again.
        </Alert>
      </div>
    );
  }
  if (verified.length === 0) {
    return (
      <div className="space-y-6">
        {orderHeader}
        <Card>
          <EmptyState
            title="No verified domains yet"
            description={
              unverifiedCount > 0
                ? "Verify ownership of a domain first. We only work on domains you have proven you control."
                : "Add and verify a domain first."
            }
            action={
              <Link
                href="/dashboard/domains"
                className={getButtonClassName("primary", "md")}
              >
                Go to domains
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {orderHeader}
      <Card>
          {pricing.mode === "test" && (
            <Alert variant="warning" title="Test mode" className="mb-4">
              Payments are in Stripe test mode. No real money is taken; use a
              Stripe test card.
            </Alert>
          )}
          <div className="max-w-md">
            <label
              htmlFor="dfy-domain"
              className="block text-caption font-semibold text-on-surface-subtle"
            >
              1. Choose a domain
            </label>
            <Select
              id="dfy-domain"
              value={domainId}
              onChange={(ev) => {
                setDomainId(ev.target.value);
                setConfirmed(false);
                setAuthorised(false);
              }}
            >
              <option value="">Select a verified domain</option>
              {verified.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
            {presetNotUsable && (
              <p role="alert" className="mt-2 text-body-sm text-error">
                That domain cannot be ordered yet. Only verified domains in this
                workspace can be selected; verify ownership first, or choose
                another domain.
              </p>
            )}
          </div>

          <fieldset className="mt-6">
            <legend className="text-caption font-semibold text-on-surface-subtle">
              2. Which platforms do you send email from? (choose up to{" "}
              {DFY_MAX_PLATFORMS})
            </legend>
            <p className="sr-only" role="status" aria-live="polite">
              {platforms.length} of {DFY_MAX_PLATFORMS} platforms selected
            </p>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              {DFY_PLATFORM_OPTIONS.map((p) => {
                const checked = platforms.includes(p.id);
                const full = platforms.length >= DFY_MAX_PLATFORMS && !checked;
                return (
                  <label
                    key={p.id}
                    className="flex min-h-11 items-center gap-2 text-body-sm text-on-surface-subtle"
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4"
                      checked={checked}
                      disabled={full}
                      onChange={(ev) =>
                        setPlatforms((cur) =>
                          ev.target.checked
                            ? [...cur, p.id]
                            : cur.filter((x) => x !== p.id),
                        )
                      }
                    />
                    {p.label}
                  </label>
                );
              })}
            </div>
            {platforms.includes("OTHER") && (
              <div className="mt-3 max-w-sm">
                <label
                  htmlFor="dfy-other"
                  className="block text-caption font-semibold text-on-surface-subtle"
                >
                  Name the other platform (one only)
                </label>
                <Input
                  id="dfy-other"
                  value={otherName}
                  maxLength={60}
                  onChange={(ev) => setOtherName(ev.target.value)}
                />
              </div>
            )}
            <p className="mt-2 text-caption text-on-surface-muted">
              Done for You covers up to {DFY_MAX_PLATFORMS} sending platforms.
              Need more? Contact us and we will quote a fixed price before
              starting. <QuoteContactLink />
            </p>
          </fieldset>

          <section aria-labelledby="dfy-scope" className="mt-6">
            <h2
              id="dfy-scope"
              className="text-body font-semibold text-on-surface"
            >
              3. Scope and price
            </h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-body-sm text-on-surface-subtle">
              <li>We review your latest scan and agree the fixes with you.</li>
              <li>
                We implement the agreed SPF, DKIM and DMARC DNS records for{" "}
                {selected ? selected.name : "the chosen domain"}, covering up to
                2 sending platforms.
              </li>
              <li>
                Google Workspace and Microsoft 365 are covered only for their
                email authentication records (SPF, DKIM, DMARC), not mailbox or
                email hosting changes.
              </li>
              <li>
                Fake-email protection (DMARC) starts in monitor-only mode, so
                nothing is blocked, unless your existing reports already show
                it is safe to start blocking.
              </li>
              <li>
                Typically 2 to 3 business days of our working time once we have
                DNS access and your platform details, excluding time waiting for
                you, third-party verification or DNS propagation.
              </li>
              <li>
                You receive a before and after scan comparison and a completion
                report.
              </li>
              <li>
                Not included: a third or further sending platform (we quote a
                fixed price before starting), email hosting changes, templates
                or campaigns, blocklist removal, or website and hosting changes.
              </li>
              <li>
                About 7 days after we finish, we run one automatic follow-up
                scan and email you the result. This is a one-off check, not
                monitoring.
              </li>
              <li>
                Ongoing monitoring is not included. That is Protect, sold
                separately.
              </li>
            </ul>
            <p className="mt-3 text-body font-semibold text-on-surface">
              Total: {price} one-time (GBP, before any applicable tax)
            </p>
          </section>

          <div className="mt-5 flex min-h-11 items-start gap-2">
            <input
              id="dfy-confirm"
              type="checkbox"
              checked={confirmed}
              disabled={!selected}
              onChange={(ev) => setConfirmed(ev.target.checked)}
              className="mt-1 h-4 w-4"
            />
            <label
              htmlFor="dfy-confirm"
              className="text-body-sm text-on-surface-subtle"
            >
              4. I confirm the domain and the {price} one-time price, and that I
              will not share passwords or API keys with the team.
            </label>
          </div>
          <div className="mt-3 flex min-h-11 items-start gap-2">
            <input
              id="dfy-authorise"
              type="checkbox"
              checked={authorised}
              disabled={!selected}
              onChange={(ev) => setAuthorised(ev.target.checked)}
              className="mt-1 h-4 w-4"
            />
            <label
              htmlFor="dfy-authorise"
              className="text-body-sm text-on-surface-subtle"
            >
              5. I’m allowed to change this domain’s settings, and I give Sendora
              permission to add or change its email-protection records (SPF,
              DKIM and DMARC) as agreed with me. I understand Sendora won’t
              make any other changes to my domain.
            </label>
          </div>

          {error && (
            <Alert variant="error" className="mt-4">
              {error}
            </Alert>
          )}
          {(domains.data?.total ?? 0) > (domains.data?.items.length ?? 0) && (
            <Alert variant="info" className="mt-4">
              Only your {domains.data?.items.length} most recent domains are
              listed here. Contact us to order for an older domain.
            </Alert>
          )}
          {paymentsUnavailable && (
            <Alert variant="info" className="mt-4">
              Payments for Done for You are not available yet.
            </Alert>
          )}
          <div className="mt-5">
            <Button
              onClick={submit}
              disabled={
                !selected ||
                !confirmed ||
                !authorised ||
                platforms.length === 0 ||
                (platforms.includes("OTHER") && !otherName.trim()) ||
                paymentsUnavailable
              }
              loading={create.isPending}
            >
              Continue to payment
            </Button>
            <p className="mt-2 text-caption text-on-surface-muted">
              You will pay on Stripe. Your order starts only after Stripe
              confirms the payment.
            </p>
          </div>
        </Card>
    </div>
  );
}

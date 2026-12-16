"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button, getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import type { PaginatedResponse } from "@/components/ui/pagination";
import { SkeletonRows } from "@/components/ui/skeleton";
import { usePricing } from "@/features/billing/api/pricing.api";
import { billingErrorMessage } from "@/features/billing/billing-errors";
import { billingPermission } from "@/features/billing/billing-state";
import { formatMoney } from "@/features/billing/money";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { apiRequest } from "@/lib/api/client";
import { isSafeCheckoutUrl } from "../order-labels";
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
  const { pricing } = usePricing();
  const [domainId, setDomainId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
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
  const submit = () => {
    if (!selected || !confirmed || create.isPending) return;
    setError(null);
    create.mutate(selected.id, {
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

  return (
    <div className="space-y-6">
      <PageHeader
        title="Order Done for You"
        description="We implement the fixes for one domain. One-time payment, independent of Protect."
        breadcrumbs={[
          { label: "Orders", href: "/dashboard/orders" },
          { label: "New order" },
        ]}
      />
      {!activeWorkspace || domains.isLoading ? (
        <Card>
          <SkeletonRows rows={3} label="Loading domains" />
        </Card>
      ) : !isOwner ? (
        <Alert variant="info" title="Only the workspace owner can order">
          Done for You is billed to the workspace owner. Ask them to place the
          order, or switch to a workspace you own.
        </Alert>
      ) : domains.isError ? (
        <Alert variant="error" title="Domains unavailable">
          We could not load your domains. Please try again.
        </Alert>
      ) : verified.length === 0 ? (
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
      ) : (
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
              }}
            >
              <option value="">Select a verified domain</option>
              {verified.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </div>

          <section aria-labelledby="dfy-scope" className="mt-6">
            <h2
              id="dfy-scope"
              className="text-body font-semibold text-on-surface"
            >
              2. Scope and price
            </h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-body-sm text-on-surface-subtle">
              <li>We review your latest scan and agree the fixes with you.</li>
              <li>
                We implement the agreed email security DNS fixes for{" "}
                {selected ? selected.name : "the chosen domain"}.
              </li>
              <li>
                You receive a before and after scan comparison and a completion
                report.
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

          <div className="mt-5 flex items-start gap-2">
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
              3. I confirm the domain and the {price} one-time price, and that I
              will not share passwords or API keys with the team.
            </label>
          </div>

          {error && (
            <Alert variant="error" className="mt-4">
              {error}
            </Alert>
          )}
          {!pricing.doneForYou.available && pricing.mode !== null && (
            <Alert variant="info" className="mt-4">
              Payments for Done for You are not available yet.
            </Alert>
          )}
          <div className="mt-5">
            <Button
              onClick={submit}
              disabled={!selected || !confirmed}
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
      )}
    </div>
  );
}

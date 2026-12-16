"use client";

import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button, getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { PaginatedResponse } from "@/components/ui/pagination";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { apiRequest } from "@/lib/api/client";
import type { WorkspaceEntitlements } from "../api/billing.api";
import { billingErrorMessage } from "../billing-errors";
import { clearProtectSelection, loadProtectSelection } from "../protect-selection";
import { useSelectedDomains } from "../use-billing";

interface DomainRow {
  id: string;
  name: string;
  isVerified: boolean;
}

/**
 * Shown only when the BACKEND confirms Protect is active (entitlements tier PROTECT) and this tab
 * remembers domains chosen before checkout. Enabling uses the same endpoint as the Protected
 * domains page; nothing here is treated as proof of payment.
 */
export function ProtectActivationPanel({
  workspaceId,
  entitlements,
}: Readonly<{ workspaceId: string; entitlements: WorkspaceEntitlements }>) {
  const { canManageWorkspace } = useActiveWorkspace();
  const [local, setLocal] = useState<string[]>([]);
  const [returnedFromCheckout, setReturnedFromCheckout] = useState(false);

  useEffect(() => {
    setLocal(loadProtectSelection(workspaceId));
    setReturnedFromCheckout(
      new URLSearchParams(window.location.search).get("checkout") === "success",
    );
  }, [workspaceId]);

  const confirmed = entitlements.tier === "PROTECT" && canManageWorkspace;
  // The server remembers the choice made before paying, so it also works after a browser or
  // device change. It is only consulted on the checkout return, and only once the backend
  // confirms Protect; it never switches anything on by itself.
  const server = useSelectedDomains(workspaceId, confirmed && returnedFromCheckout);
  const selection = [...new Set([...local, ...(server.data?.domainIds ?? [])])];

  if (!confirmed || selection.length === 0) return null;
  return (
    <ActivationCard
      workspaceId={workspaceId}
      selection={selection}
      onDone={() => setLocal([])}
    />
  );
}

function ActivationCard({
  workspaceId,
  selection,
  onDone,
}: Readonly<{ workspaceId: string; selection: string[]; onDone: () => void }>) {
  const qc = useQueryClient();
  const [failures, setFailures] = useState<string[]>([]);
  const active = true;

  const domains = useQuery({
    queryKey: ["protected-domains-list", workspaceId],
    queryFn: () => apiRequest<PaginatedResponse<DomainRow>>("/domains?page=1&limit=100"),
    enabled: active,
  });
  const chosen = (domains.data?.items ?? []).filter(
    (d) => selection.includes(d.id) && d.isVerified,
  );
  const monitoring = useQueries({
    queries: chosen.map((d) => ({
      queryKey: ["protection-monitoring", workspaceId, d.id],
      queryFn: () => apiRequest<{ enabled: boolean }>(`/domains/${d.id}/monitoring`),
    })),
  });
  const pending = chosen.filter((_, i) => monitoring[i]?.data?.enabled === false);
  const loading = domains.isLoading || monitoring.some((m) => m.isLoading);

  const activate = useMutation({
    mutationFn: async () => {
      const failed: string[] = [];
      for (const d of pending) {
        try {
          await apiRequest(`/domains/${d.id}/monitoring/enable`, { method: "POST" });
        } catch (err) {
          failed.push(`${d.name}: ${billingErrorMessage(err)}`);
        }
      }
      return failed;
    },
    onSuccess: (failed) => {
      setFailures(failed);
      if (failed.length === 0) {
        clearProtectSelection(workspaceId);
        onDone();
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["protection-monitoring"] });
      void qc.invalidateQueries({ queryKey: ["monitoring"] });
      void qc.invalidateQueries({ queryKey: ["billing"] });
    },
  });

  const nothingLeft = active && !loading && pending.length === 0 && failures.length === 0;
  useEffect(() => {
    // Everything chosen is already protected: the remembered choice is no longer needed.
    if (nothingLeft) clearProtectSelection(workspaceId);
  }, [nothingLeft, workspaceId]);

  if (!active || loading || nothingLeft) return null;

  return (
    <Card aria-labelledby="activate-title">
      <h2 id="activate-title" className="text-h3 font-semibold text-on-surface">
        Switch on protection for your chosen domains
      </h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        Your payment is confirmed. You chose these domains before paying:
      </p>
      <ul className="mt-2 list-disc pl-5 font-mono text-body-sm text-on-surface">
        {pending.map((d) => (
          <li key={d.id}>{d.name}</li>
        ))}
      </ul>
      {failures.length > 0 && (
        <Alert variant="error" title="Some domains could not be switched on" className="mt-3">
          <ul className="list-disc pl-4">
            {failures.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </Alert>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        <Button onClick={() => activate.mutate()} loading={activate.isPending} disabled={pending.length === 0}>
          Activate {pending.length} domain{pending.length === 1 ? "" : "s"}
        </Button>
        <Link href="/dashboard/protected-domains" className={getButtonClassName("secondary", "md")}>
          Choose different domains
        </Link>
      </div>
    </Card>
  );
}

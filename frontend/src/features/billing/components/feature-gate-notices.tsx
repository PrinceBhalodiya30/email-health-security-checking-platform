"use client";

import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { useEntitlements } from "../use-billing";
import { ProtectRequiredNotice } from "./protect-required-notice";

/** Renders only when the backend says the workspace lacks the capability (never while loading or on error). */
export function MonitoringProtectNotice({
  className,
}: Readonly<{ className?: string }>) {
  const { activeWorkspace } = useActiveWorkspace();
  const { data } = useEntitlements(activeWorkspace?.id);
  if (!data || data.scheduledMonitoring) return null;
  return (
    <ProtectRequiredNotice
      className={className}
      workspaceId={activeWorkspace?.id}
      feature="Scheduled monitoring"
      benefit="Protect runs recurring checks on the domains you choose and alerts you when records change."
    />
  );
}

export function DmarcProtectNotice({
  className,
}: Readonly<{ className?: string }>) {
  const { activeWorkspace } = useActiveWorkspace();
  const { data } = useEntitlements(activeWorkspace?.id);
  if (!data || data.continuousDmarc) return null;
  return (
    <ProtectRequiredNotice
      className={className}
      workspaceId={activeWorkspace?.id}
      feature="Automatic fake-email monitoring"
      benefit="Without Protect, the daily summaries that Gmail, Outlook and others send about your email are not read automatically. You can still upload them by hand below."
    />
  );
}

export function LookalikeProtectNotice({
  className,
}: Readonly<{ className?: string }>) {
  const { activeWorkspace } = useActiveWorkspace();
  const { data } = useEntitlements(activeWorkspace?.id);
  if (!data || data.lookalikeMonitoring) return null;
  return (
    <ProtectRequiredNotice
      className={className}
      workspaceId={activeWorkspace?.id}
      feature="Look-alike domain monitoring"
      benefit="Protect checks for newly registered look-alike and impersonation domains and alerts you when active threats appear."
    />
  );
}

export function EmailTestProtectNotice({
  className,
}: Readonly<{ className?: string }>) {
  const { activeWorkspace } = useActiveWorkspace();
  const { data } = useEntitlements(activeWorkspace?.id);
  if (!data || data.scheduledMonitoring) return null;
  return (
    <ProtectRequiredNotice
      className={className}
      workspaceId={activeWorkspace?.id}
      feature="Real email testing"
      benefit="Send a live email from your store or mail provider to verify SPF, DKIM, DMARC alignment, and TLS encryption. Past test results remain readable below."
    />
  );
}

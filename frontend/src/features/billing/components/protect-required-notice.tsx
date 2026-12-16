import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { getButtonClassName } from "@/components/ui/button";

/**
 * Shown where a Protect-only feature is unavailable. Explains the benefit and offers the upgrade
 * path without blocking unrelated Free features.
 */
export function ProtectRequiredNotice({
  feature,
  benefit,
  workspaceId,
  className,
}: Readonly<{
  feature: string;
  benefit: string;
  workspaceId: string | null | undefined;
  className?: string;
}>) {
  return (
    <Alert
      variant="info"
      title={`${feature} is part of Protect`}
      className={className}
      action={
        workspaceId ? (
          <Link
            href={`/dashboard/workspaces/${workspaceId}/billing`}
            className={getButtonClassName("secondary", "sm")}
          >
            View Protect
          </Link>
        ) : (
          <Link
            href="/pricing"
            className={getButtonClassName("secondary", "sm")}
          >
            See plans
          </Link>
        )
      }
    >
      {benefit} Manual scans, reports, history and the Fix Wizard stay free.
    </Alert>
  );
}

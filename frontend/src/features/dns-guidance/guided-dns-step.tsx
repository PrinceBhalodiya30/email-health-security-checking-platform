"use client";

import { Check, Copy, Mail } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import { SkeletonRows } from "@/components/ui/skeleton";

/** Provider-aware instructions returned by the API (see `GET /domains/:id/verification/dns-guidance`). */
export interface DnsGuidance {
  detected: string;
  detectedLabel: string;
  selected: string;
  selectedLabel: string;
  options: ReadonlyArray<{ id: string; label: string }>;
  steps: string[];
}

export interface DnsRecordToAdd {
  type: string;
  /** Full host, e.g. `_emailhealth-verify.example.com`. */
  host: string;
  value: string;
}

export interface DnsCheckResult {
  ok: boolean;
  message: string;
}

/**
 * One plain-English "change a setting at your domain provider" step: why it matters, who
 * manages the domain, the record details with copy buttons, the steps for that provider,
 * a live "Check now", and ways out (email a developer).
 * Reused by every DNS step so wording and behaviour stay consistent.
 */
export function GuidedDnsStep({
  domain,
  why,
  records,
  guidance,
  guidanceLoading = false,
  guidanceError = false,
  onProviderChange,
  onCheck,
  isChecking,
  canCheck,
  result,
  expiresAt,
  developerSubject,
  doneForYouHref,
}: Readonly<{
  domain: string;
  why: ReactNode;
  records: DnsRecordToAdd[];
  guidance: DnsGuidance | undefined;
  guidanceLoading?: boolean;
  guidanceError?: boolean;
  /** `null` means "go back to the detected provider". */
  onProviderChange: (providerId: string | null) => void;
  onCheck: () => void;
  isChecking: boolean;
  canCheck: boolean;
  result?: DnsCheckResult | null;
  expiresAt?: string;
  developerSubject: string;
  /** Only offer Done for You where it can actually be ordered. */
  doneForYouHref?: string;
}>) {
  const [copied, setCopied] = useState<string | null>(null);
  const [copyError, setCopyError] = useState(false);

  async function copy(key: string, value: string) {
    setCopyError(false);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      setCopied(key);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopyError(true);
    }
  }

  const developerLink = buildDeveloperMailto({
    subject: developerSubject,
    domain,
    steps: guidance?.steps ?? [],
    records,
  });

  return (
    <div className="space-y-5">
      <p className="text-body-sm text-on-surface-subtle">{why}</p>

      <div>
        <label htmlFor="dns-guidance-provider" className="text-body-sm font-semibold text-on-surface">
          Where did you buy your domain?
        </label>
        <p className="text-caption text-on-surface-muted">
          This is the company that manages your domain settings, such as GoDaddy or Cloudflare.
        </p>
        {guidance ? (
          <Select
            id="dns-guidance-provider"
            value={guidance.selected}
            onChange={(e) =>
              onProviderChange(e.target.value === guidance.detected ? null : e.target.value)
            }
            className="mt-1.5 block w-full rounded-lg border border-outline bg-surface px-3 py-2 text-body text-on-surface sm:max-w-sm"
          >
            {guidance.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
                {o.id === guidance.detected && o.id !== "generic" ? " (we think this one)" : ""}
              </option>
            ))}
          </Select>
        ) : guidanceLoading ? (
          <div className="mt-2"><SkeletonRows rows={1} label="Finding your domain provider" /></div>
        ) : null}
      </div>

      {guidanceError && (
        <Alert variant="warning">
          We couldn’t load steps for your provider. The general steps below still work, or send
          them to your developer.
        </Alert>
      )}

      <div>
        <p className="text-body-sm font-semibold text-on-surface">What to do</p>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-body-sm text-on-surface-subtle">
          <li>
            Add the DNS record below at your provider.
            <div className="mt-2.5 space-y-3">
              {records.map((r) => (
                <div
                  key={`${r.type}:${r.host}`}
                  className="space-y-3 rounded-lg border border-outline-subtle bg-surface-subtle p-3.5"
                >
                  <div>
                    <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                      Record type
                    </p>
                    <p className="mt-1 font-mono text-body-sm font-semibold text-on-surface">
                      {r.type}
                    </p>
                  </div>
                  <div>
                    <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                      Name (host)
                    </p>
                    <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
                      <code className="min-w-0 flex-1 break-all rounded border border-outline bg-surface px-3 py-2 font-mono text-caption text-on-surface">
                        {r.host}
                      </code>
                      <CopyButton
                        label="Copy the name"
                        done={copied === `${r.host}:name`}
                        onClick={() => void copy(`${r.host}:name`, r.host)}
                      />
                    </div>
                  </div>
                  <div>
                    <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                      Value
                    </p>
                    <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
                      <code className="min-w-0 flex-1 break-all rounded border border-outline bg-surface px-3 py-2 font-mono text-caption text-on-surface">
                        {r.value}
                      </code>
                      <CopyButton
                        label="Copy the value"
                        done={copied === `${r.host}:value`}
                        onClick={() => void copy(`${r.host}:value`, r.value)}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {copyError && (
              <span role="alert" className="mt-1.5 block text-caption text-error">
                We couldn’t copy automatically. Please select the text above and copy it by hand.
              </span>
            )}
          </li>
          {(guidance?.steps ?? []).map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <p className="mt-2 text-caption text-on-surface-muted">
          Button names can differ slightly at your provider.
        </p>
      </div>

      <div className="space-y-3 rounded-xl border border-outline-subtle bg-surface-subtle p-4">
        <p className="text-body-sm font-semibold text-on-surface">Then check it worked</p>
        <p className="text-caption text-on-surface-muted">
          Changes usually show up within 5 to 30 minutes, but can take a few hours. If it isn’t
          there yet, wait a little and press the button again.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {canCheck && (
            <Button size="sm" onClick={onCheck} disabled={isChecking}>
              {isChecking ? "Checking..." : "Check now"}
            </Button>
          )}
          {expiresAt && (
            <span className="text-caption text-on-surface-muted">
              This code expires {new Date(expiresAt).toLocaleString()}.
            </span>
          )}
        </div>
        {result && (
          <div
            role="status"
            className={`rounded-lg border p-3 text-body-sm ${
              result.ok
                ? "border-pass/30 bg-pass-container text-on-pass-container"
                : "border-warn/30 bg-warn-container text-on-warn-container"
            }`}
          >
            <p>{result.message}</p>
            {!result.ok && (
              <p className="mt-1 text-caption">
                Not showing up? Check that the name and value were pasted exactly, with no extra
                spaces, and that you saved the change.
              </p>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-body-sm">
        <span className="text-on-surface-muted">Prefer not to do this yourself?</span>
        <a
          href={developerLink}
          className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Mail className="h-4 w-4" aria-hidden="true" />
          Email these steps to my developer
        </a>
        {doneForYouHref && (
          <a
            href={doneForYouHref}
            className="inline-flex min-h-11 items-center font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Have us do it for you
          </a>
        )}
      </div>
    </div>
  );
}

function CopyButton({
  label,
  done,
  onClick,
}: Readonly<{ label: string; done: boolean; onClick: () => void }>) {
  return (
    <Button size="sm" variant="secondary" onClick={onClick} className="shrink-0">
      {done ? (
        <Check className="h-3.5 w-3.5 text-pass" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span>{done ? "Copied" : label}</span>
    </Button>
  );
}

/** Opens the user's own mail app with the steps filled in. Nothing is sent through our servers. */
export function buildDeveloperMailto(input: {
  subject: string;
  domain: string;
  steps: string[];
  records: DnsRecordToAdd[];
}): string {
  const lines = [
    `Hi,`,
    ``,
    `Could you please add the following DNS record for ${input.domain}?`,
    ``,
    ...input.records.flatMap((r) => [
      `Type: ${r.type}`,
      `Name: ${r.host}`,
      `Value: ${r.value}`,
      ``,
    ]),
    ...(input.steps.length > 0
      ? [`Steps:`, ...input.steps.map((s, i) => `${i + 1}. ${s}`), ``]
      : []),
    `Once it's saved, please let me know. Thanks!`,
  ];
  return `mailto:?subject=${encodeURIComponent(input.subject)}&body=${encodeURIComponent(lines.join("\n"))}`;
}

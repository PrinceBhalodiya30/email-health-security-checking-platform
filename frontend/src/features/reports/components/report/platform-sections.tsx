'use client';

import { Button } from '@/components/ui/button';
import {
CustomDkimSelectorResult,
DetectedPlatformAssessment,
SenderRuleChecklistItem
} from '@/types/public-scan';
import { Input } from '@/components/ui/field';

export function DetectedPlatformsSection({
  platforms,
}: Readonly<{
  platforms: DetectedPlatformAssessment[];
}>) {
  if (platforms.length === 0) return null;

  return (
    <section aria-labelledby="who-sends-heading" className="flex flex-col gap-3">
      <div>
        <h2
          id="who-sends-heading"
          className="text-[18px] font-semibold leading-[26px] text-on-surface"
        >
          Who sends as you ({platforms.length})
        </h2>
        <p className="text-body-sm text-on-surface-muted">
          Sending services detected from your SPF, DKIM, and MX records.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {platforms.map((item) => {
          let badgeClass = 'bg-error-container text-on-error-container';
          let badgeText = 'Not authenticated';
          if (item.authStatus === 'FULLY_SET_UP') {
            badgeClass = 'bg-pass-container text-on-pass-container';
            badgeText = 'Fully set up';
          } else if (item.authStatus === 'PARTLY_SET_UP') {
            badgeClass = 'bg-warn-container text-on-warn-container';
            badgeText = 'Partly set up';
          }

          return (
            <div
              key={item.platform}
              className="flex flex-col gap-2.5 rounded-xl border border-outline-subtle bg-surface p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-body font-semibold text-on-surface">{item.platform}</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-caption font-semibold ${badgeClass}`}
                >
                  {badgeText}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {item.evidence.map((ev) => (
                  <span
                    key={ev}
                    className="rounded bg-surface-muted px-2 py-0.5 font-mono text-caption text-on-surface-subtle"
                  >
                    {ev}
                  </span>
                ))}
              </div>
              {item.missingAuth && (
                <p className="text-caption font-medium text-on-warn-container">{item.missingAuth}</p>
              )}
              <p className="text-caption leading-[18px] text-on-surface-subtle">{item.setupSteps}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function SenderRulesSection({
  rules,
}: Readonly<{
  rules: SenderRuleChecklistItem[];
}>) {
  if (rules.length === 0) return null;

  return (
    <section aria-labelledby="sender-rules-heading" className="flex flex-col gap-3">
      <div>
        <h2
          id="sender-rules-heading"
          className="text-[18px] font-semibold leading-[26px] text-on-surface"
        >
          Gmail, Yahoo &amp; Outlook sender rules
        </h2>
        <p className="text-body-sm text-on-surface-muted">
          Bulk-sender requirements checked against your DNS records vs. metrics that require
          checking in your email platform.
        </p>
      </div>
      <div className="divide-y divide-outline-subtle overflow-hidden rounded-xl border border-outline-subtle bg-surface">
        {rules.map((rule) => {
          let pillClass = 'bg-surface-muted text-on-surface-muted';
          if (rule.status === 'PASS') {
            pillClass = 'bg-pass-container text-on-pass-container';
          } else if (rule.status === 'FAIL') {
            pillClass = 'bg-error-container text-on-error-container';
          } else if (rule.status === 'PLATFORM_CHECK') {
            pillClass = 'bg-primary-container text-on-primary-container';
          }

          return (
            <div
              key={rule.id}
              className="flex flex-col justify-between gap-2 px-5 py-3.5 sm:flex-row sm:items-center"
            >
              <div className="min-w-0">
                <p className="text-body font-semibold text-on-surface">{rule.rule}</p>
                <p className="text-caption text-on-surface-muted">{rule.detail}</p>
              </div>
              <span
                className={`shrink-0 self-start rounded-full px-2.5 py-1 text-caption font-semibold sm:self-center ${pillClass}`}
              >
                {rule.statusLabel}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function CustomDkimSelectorBox({
  selector,
  onSelectorChange,
  onSubmit,
  isLoading,
  error,
  result,
  dkimPassed = false,
}: Readonly<{
  selector: string;
  onSelectorChange: (value: string) => void;
  onSubmit: () => void;
  isLoading: boolean;
  error: string | null;
  result: CustomDkimSelectorResult | null;
  /** When true, tucks the form behind a quiet toggle so passing reports stay clean. */
  dkimPassed?: boolean;
}>) {
  const formBody = (
    <>
      <p className="mb-3 text-caption text-on-surface-muted">
        We check common email providers automatically. If your provider gave you
        a custom DKIM name (selector), enter it here to test it and update your
        score.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
      >
        <label className="flex flex-1 flex-col gap-1 text-caption font-semibold text-on-surface-subtle">
          <span>Check a custom DKIM selector</span>
          <Input
            type="text"
            value={selector}
            onChange={(e) => onSelectorChange(e.target.value)}
            placeholder="e.g. kl, s1, google, mail"
            className="rounded-lg border border-outline bg-surface px-3 py-2 font-mono text-body-sm font-normal text-on-surface"
          />
        </label>
        <Button type="submit" size="sm" disabled={isLoading || !selector.trim()}>
          {isLoading ? 'Checking...' : 'Check DKIM Selector'}
        </Button>
      </form>
      {error && (
        <p role="alert" className="mt-2 text-caption text-error">
          {error}
        </p>
      )}
      {result && (
        <div
          role="status"
          aria-live="polite"
          className={`mt-3 rounded-lg border px-3 py-2 text-caption ${getCustomSelectorToneClass(result)}`}
        >
          <p className="font-semibold">
            {result.fqdn} — {result.detail}
          </p>
          {result.record && (
            <code className="mt-1 block break-all font-mono text-caption opacity-85">
              {result.record}
            </code>
          )}
          {result.cnameTarget && (
            <p className="mt-1">
              CNAME target: <code className="font-mono">{result.cnameTarget}</code>
            </p>
          )}
          {result.validKey && result.keyType && (
            <p className="mt-1">
              Key: {result.keyType.toUpperCase()}
              {result.keyBits ? ` ${result.keyBits}-bit` : ''}
            </p>
          )}
          {result.newScore != null && result.previousScore != null && (
            <p className="mt-1 font-semibold" data-testid="dkim-selector-score">
              Score {result.previousScore} → {result.newScore}
              {result.scoreDelta ? ` (${result.scoreDelta > 0 ? '+' : ''}${result.scoreDelta})` : ''}
            </p>
          )}
        </div>
      )}
    </>
  );

  if (dkimPassed) {
    return (
      <details
        open={Boolean(result || error)}
        className="rounded-xl border border-outline-subtle bg-surface px-4 py-3 print:hidden"
      >
        <summary className="cursor-pointer text-body-sm font-medium text-on-surface-subtle hover:text-on-surface">
          Using another email service? Check an additional DKIM selector
        </summary>
        <div className="mt-3 border-t border-outline-subtle/70 pt-3">
          {formBody}
        </div>
      </details>
    );
  }

  return (
    <div className="rounded-xl border border-outline-subtle bg-surface p-4 print:hidden">
      {formBody}
    </div>
  );
}

export function getCustomSelectorToneClass(result: CustomDkimSelectorResult): string {
  if (result.validKey) {
    return 'border-pass/30 bg-pass-container text-on-pass-container';
  }
  if (result.status === 'DNS_ERROR') {
    return 'border-warn/30 bg-warn-container text-on-warn-container';
  }
  return 'border-outline bg-surface-subtle text-on-surface-subtle';
}

export function scoreBarColor(value: number | null): string {
  if (value === null) return 'bg-surface-muted';
  if (value >= 85) return 'bg-pass';
  if (value >= 60) return 'bg-warn';
  return 'bg-error';
}


'use client';

import { PageHeader } from '@/components/ui/page-header';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Loader2, Radar, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useState } from 'react';
import { useCurrentUser } from '@/features/auth/current-user';
import { StatusBadge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { Button, getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { WizardCloudflareSection } from '@/features/pro/components/domain-pro-panels';
import { DownloadButton } from '@/features/reports/components/download-button';
import { FixWizardOutcome, FixWizardProgress } from '@/features/reports/components/fix-wizard-progress';
import { PlanChoiceStrip } from '@/features/reports/components/plan-choice-strip';
import { EmailFixesCard } from '@/features/reports/components/email-fixes-card';
import { useCreateUserScanMutation } from '@/features/scanner/hooks/use-public-scan';
import { ApiError, apiRequest } from '@/lib/api/client';
import { Select } from '@/components/ui/field';
import { NoRecordNotice } from '@/features/reports/components/no-record-notice';
import { stepIdForCheck } from '@/features/reports/utils/wizard-link';

interface FixPlanStep {
  id: string;
  stepOrder: number;
  /** Which scan check this step fixes; used for deep links from the report (?check=SPF). */
  checkType?: string | null;
  title: string;
  location: string | null;
  timing: string | null;
  recordText: string | null;
  recordType: string | null;
  host: string | null;
  currentValue: string | null;
  recommendedValue: string | null;
  ttl: string | null;
  copyValue: string | null;
  providerInstructions?: string[];
  instructions?: string[];
  prerequisites?: string[];
  risk?: string | null;
  expectedImpact?: string | null;
  verificationSteps?: string[];
  userConfirmed: boolean;
  technicallyVerified: boolean;
  requiresRescan: boolean;
  recheckHistory: Array<{
    id: string;
    currentStatus: string;
    outcome: string;
    summary: string | null;
    observedValue: string | null;
    previousScore?: number | null;
    newScore?: number | null;
    scoreDelta?: number | null;
    checkedAt: string;
  }>;
}

function formatScoreChange(
  previous: number | null | undefined,
  next: number | null | undefined,
  delta: number | null | undefined,
): string | null {
  if (previous == null || next == null) return null;
  const sign = delta != null && delta > 0 ? '+' : '';
  return `Score ${previous} → ${next}${delta != null ? ` (${sign}${delta})` : ''}`;
}

interface DnsProviderInfo {
  selected: string;
  selectedLabel: string;
  detected: string;
  detectedLabel: string;
  detectionReason: string;
  overridden: boolean;
  options: Array<{ id: string; label: string }>;
}

interface FixPlanView {
  dnsProvider?: DnsProviderInfo | null;
  id: string;
  scanId: string;
  domain: string;
  headline: string | null;
  steps: FixPlanStep[];
}

function FixWizardContent({ scanId, userId }: Readonly<{ scanId: string; userId: string }>) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyErr, setCopyErr] = useState<string | null>(null);
  const [rescanErr, setRescanErr] = useState<string | null>(null);
  const [stepStatusMsg, setStepStatusMsg] = useState<string | null>(null);
  const [stepErr, setStepErr] = useState<string | null>(null);
  // null = use the provider detected from the domain's nameservers.
  const [providerOverride, setProviderOverride] = useState<string | null>(null);
  const rescanMutation = useCreateUserScanMutation(userId);
  const providerQuery = providerOverride ? `?provider=${encodeURIComponent(providerOverride)}` : '';

  const planQuery = useQuery({
    queryKey: ['fix-plan', scanId, providerOverride],
    placeholderData: (previous) => previous,
    queryFn: async () => {
      try {
        return await apiRequest<FixPlanView>(`/fix-plans/by-scan/${scanId}${providerQuery}`);
      } catch (err: unknown) {
        if (err instanceof ApiError && err.statusCode === 404) {
          return apiRequest<FixPlanView>(`/fix-plans/from-scan/${scanId}${providerQuery}`, {
            method: 'POST',
          });
        }
        throw err;
      }
    },
  });

  const toggleStep = useMutation({
    mutationFn: ({ stepId, userConfirmed }: { stepId: string; userConfirmed: boolean }) =>
      apiRequest(`/fix-plans/by-scan/${scanId}/steps/${stepId}`, {
        method: 'PATCH',
        body: { userConfirmed },
      }),
    onMutate: () => {
      setStepErr(null);
      setStepStatusMsg(null);
    },
    onSuccess: (_data, variables) => {
      setStepErr(null);
      setStepStatusMsg(
        variables.userConfirmed ? 'Step marked as applied.' : 'Step confirmation undone.',
      );
      void queryClient.invalidateQueries({ queryKey: ['fix-plan', scanId] });
    },
    onError: (err: unknown) => {
      setStepErr(
        err instanceof Error ? err.message : 'Unable to save step progress. Please try again.',
      );
    },
  });

  const verifyStep = useMutation({
    mutationFn: (stepId: string) =>
      apiRequest<{
        outcome: 'FIXED' | 'ALREADY_OK' | 'NOT_YET' | 'REGRESSED' | 'UNKNOWN';
        currentStatus: string;
        summary: string;
        previousScore: number | null;
        newScore: number | null;
        scoreDelta: number | null;
      }>(`/fix-plans/by-scan/${scanId}/steps/${stepId}/verify`, {
        method: 'POST',
      }),
    onMutate: () => {
      setStepErr(null);
      setStepStatusMsg(null);
    },
    onSuccess: (result) => {
      setStepErr(null);
      const outcomeMessages: Record<string, string> = {
        FIXED: 'The DNS check passed with fresh evidence.',
        ALREADY_OK: 'This check was already passing, so nothing needed fixing.',
        NOT_YET: 'The DNS change is not visible yet.',
        REGRESSED:
          'This check passed in the original scan but is now failing or warning. A recent DNS change may have broken it.',
      };
      const scoreChange = formatScoreChange(
        result.previousScore,
        result.newScore,
        result.scoreDelta,
      );
      const base =
        outcomeMessages[result.outcome] ??
        'We could not confirm the change. See the verification details.';
      setStepStatusMsg(scoreChange ? `${base} ${scoreChange}.` : base);
      void queryClient.invalidateQueries({ queryKey: ['fix-plan', scanId] });
    },
    onError: (err: unknown) => {
      setStepErr(
        err instanceof Error ? err.message : 'Unable to verify this step. Please try again.',
      );
    },
  });

  const plan = planQuery.data;
  const startRescan = async () => {
    if (!plan?.domain) return;
    setRescanErr(null);
    try {
      const res = await rescanMutation.mutateAsync(plan.domain);
      router.push(`/dashboard/scans/${res.scanId}/progress`);
    } catch (err: unknown) {
      setRescanErr(err instanceof Error ? err.message : 'Unable to start verification rescan.');
    }
  };
  const steps = plan?.steps ?? [];
  const [focusedStepId, setFocusedStepId] = useState<string | null>(null);
  const stepCount = steps.length;

  // A report finding links here with ?check=SPF: bring that step into view once and highlight it.
  useEffect(() => {
    if (stepCount === 0) return;
    const wanted = new URLSearchParams(window.location.search).get('check');
    const id = stepIdForCheck(plan?.steps ?? [], wanted);
    if (!id) return;
    setFocusedStepId(id);
    document.getElementById(`fix-step-${id}`)?.scrollIntoView({ block: 'start' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once when steps first load
  }, [stepCount]);
  const confirmedCount = steps.filter((s) => s.userConfirmed).length;

  let planContent: ReactNode;
  if (planQuery.isLoading) {
    planContent = (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  } else if (planQuery.isError) {
    planContent = (
      <Card className="border-error/30 bg-error-container text-on-error-container">
        <p className="text-body font-medium">
          {planQuery.error instanceof Error
            ? planQuery.error.message
            : 'Unable to load Fix Plan for this scan.'}
        </p>
      </Card>
    );
  } else if (plan?.steps.length === 0) {
    planContent = (
      <Card>
        <p className="text-body text-on-surface-subtle">
          No remediation steps needed — no FAIL or WARN checks were found in this scan.
        </p>
      </Card>
    );
  } else {
    planContent = (
      <div className="space-y-4">
        {steps.map((step) => {
          let stepBadgeStatus: 'PASS' | 'INFO' | 'WARN' = 'WARN';
          if (step.technicallyVerified) {
            stepBadgeStatus = 'PASS';
          } else if (step.userConfirmed) {
            stepBadgeStatus = 'INFO';
          }
          return (
            <Card
              key={step.id}
              id={`fix-step-${step.id}`}
              className={`scroll-mt-24 ${focusedStepId === step.id ? 'ring-2 ring-primary' : ''}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-caption font-bold text-primary">
                      STEP {step.stepOrder}
                    </span>
                    {step.timing && (
                      <span className="rounded bg-surface-muted px-2 py-0.5 text-caption font-semibold text-on-surface-muted">
                        {({ NOW: 'Fix now', THIS_WEEK: 'Fix this week', LATER: 'Fix later' } as Record<string, string>)[step.timing] ?? step.timing}
                      </span>
                    )}
                    <StatusBadge status={stepBadgeStatus} />
                  </div>
                <h3 className="mt-1.5 text-h3 font-semibold text-on-surface">{step.title}</h3>
                {step.location && (
                  <p className="mt-0.5 font-mono text-caption text-on-surface-muted">
                    Where: {step.location}
                  </p>
                )}
              </div>

              <Button
                size="sm"
                variant={step.userConfirmed ? 'secondary' : 'primary'}
                disabled={toggleStep.isPending}
                onClick={() =>
                  toggleStep.mutate({
                    stepId: step.id,
                    userConfirmed: !step.userConfirmed,
                  })
                }
              >
                {step.userConfirmed ? 'Confirmed (Undo)' : 'Mark as Applied'}
              </Button>
            </div>

            {(step.risk || step.expectedImpact) && (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {step.risk && (
                  <div className="rounded-lg border border-outline-subtle bg-surface-subtle p-3">
                    <p className="text-caption font-semibold text-on-surface">Why this matters</p>
                    <p className="mt-1 text-body-sm text-on-surface-subtle">{step.risk}</p>
                  </div>
                )}
                {step.expectedImpact && (
                  <div className="rounded-lg border border-outline-subtle bg-surface-subtle p-3">
                    <p className="text-caption font-semibold text-on-surface">What you gain</p>
                    <p className="mt-1 text-body-sm text-on-surface-subtle">{step.expectedImpact}</p>
                  </div>
                )}
              </div>
            )}

            {step.instructions && step.instructions.length > 0 && (
              <div className="mt-4 rounded-lg border border-outline-subtle p-3">
                <p className="text-caption font-semibold text-on-surface">What to do, step by step</p>
                <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-body-sm text-on-surface-subtle">
                  {step.instructions.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ol>
                {step.prerequisites && step.prerequisites.length > 0 && (
                  <>
                    <p className="mt-4 text-caption font-semibold text-on-surface">Before you start (have ready)</p>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-body-sm text-on-surface-subtle">
                      {step.prerequisites.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </>
                )}
                {step.verificationSteps && step.verificationSteps.length > 0 && (
                  <>
                    <p className="mt-4 text-caption font-semibold text-on-surface">How you will know it worked</p>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-body-sm text-on-surface-subtle">
                      {step.verificationSteps.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}

            {(step.recordType || step.host || step.currentValue || step.recommendedValue) && (
              <dl className="mt-4 grid gap-3 rounded-lg border border-outline-subtle bg-surface-subtle p-3 text-caption sm:grid-cols-2">
                {step.recordType && (
                  <div>
                    <dt className="text-on-surface-muted">Record type</dt>
                    <dd className="mt-1 font-mono font-semibold text-on-surface">
                      {step.recordType}
                    </dd>
                  </div>
                )}
                {step.host && (
                  <div>
                    <dt className="text-on-surface-muted">Host/name</dt>
                    <dd className="mt-1 break-all font-mono font-semibold text-on-surface">
                      {step.host}
                    </dd>
                  </div>
                )}
                {step.currentValue && (
                  <div className="sm:col-span-2">
                    <dt className="text-on-surface-muted">Current value</dt>
                    <dd className="mt-1 break-all font-mono text-on-surface">
                      {step.currentValue}
                    </dd>
                  </div>
                )}
                {step.recommendedValue && (
                  <div className="sm:col-span-2">
                    <dt className="text-on-surface-muted">Recommended value</dt>
                    <dd className="mt-1 break-all font-mono font-semibold text-on-surface">
                      {step.recommendedValue}
                    </dd>
                  </div>
                )}
                {step.ttl && (
                  <div>
                    <dt className="text-on-surface-muted">TTL</dt>
                    <dd className="mt-1 font-mono text-on-surface">{step.ttl}</dd>
                  </div>
                )}
              </dl>
            )}

            <NoRecordNotice
              checkType={step.checkType}
              hasValue={Boolean(step.recordText || step.recommendedValue)}
            />

            {step.recordText && (
              <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-outline-subtle bg-surface-subtle p-3">
                <code className="overflow-x-auto font-mono text-caption text-on-surface">
                  {step.recordText}
                </code>
                <button
                  type="button"
                  onClick={async () => {
                    setCopyErr(null);
                    try {
                      if (!navigator.clipboard?.writeText) {
                        throw new Error('Clipboard unavailable');
                      }
                      await navigator.clipboard.writeText(step.copyValue ?? step.recordText ?? '');
                      setCopiedId(step.id);
                      setStepStatusMsg('DNS record copied to clipboard.');
                      setTimeout(() => setCopiedId(null), 1500);
                    } catch {
                      setCopyErr('Unable to copy to clipboard. Copy the DNS record manually.');
                    }
                  }}
                  className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded border border-outline bg-surface text-on-surface-muted hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  aria-label="Copy DNS record"
                >
                  {copiedId === step.id ? (
                    <Check className="h-3.5 w-3.5 text-pass" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            )}
            {step.providerInstructions && step.providerInstructions.length > 0 && (
              <details className="mt-4 rounded-lg border border-outline-subtle p-3" open>
                <summary className="cursor-pointer text-caption font-semibold text-on-surface">
                  How to do this in {plan?.dnsProvider?.selectedLabel ?? 'your DNS provider'}
                </summary>
                <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-body-sm text-on-surface-subtle">
                  {step.providerInstructions.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ol>
              </details>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button
                size="sm"
                variant="secondary"
                disabled={verifyStep.isPending}
                onClick={() => verifyStep.mutate(step.id)}
              >
                {verifyStep.isPending ? 'Checking DNS...' : 'Verify with DNS'}
              </Button>
              <p className="text-caption text-on-surface-muted">
                {step.technicallyVerified
                  ? 'Latest DNS check confirms this fix.'
                  : 'DNS verification is separate from marking the step as applied.'}
              </p>
            </div>

            {step.recheckHistory.length > 0 && (
              <details className="mt-4 rounded-lg border border-outline-subtle p-3">
                <summary className="cursor-pointer text-caption font-semibold text-on-surface">
                  Verification history ({step.recheckHistory.length})
                </summary>
                <ul className="mt-3 space-y-3">
                  {step.recheckHistory.map((result) => (
                    <li key={result.id} className="border-t border-outline-subtle pt-3 text-caption">
                      <p className="font-semibold text-on-surface">
                        {result.outcome.replaceAll('_', ' ')} · {result.currentStatus}
                        <time className="ml-2 font-normal text-on-surface-muted">
                          {new Date(result.checkedAt).toLocaleString()}
                        </time>
                      </p>
                      {formatScoreChange(result.previousScore, result.newScore, result.scoreDelta) && (
                        <p className="mt-1 font-semibold text-on-surface">
                          {formatScoreChange(result.previousScore, result.newScore, result.scoreDelta)}
                        </p>
                      )}
                      {result.summary && (
                        <p className="mt-1 text-on-surface-subtle">{result.summary}</p>
                      )}
                      {result.observedValue && (
                        <code className="mt-1 block break-all font-mono text-on-surface-muted">
                          {result.observedValue}
                        </code>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}

            </Card>
          );
        })}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <PageHeader
          breadcrumbs={[
            { label: "Scans", href: "/dashboard/scans" },
            { label: plan ? plan.domain : "Scan", href: `/dashboard/scans/${scanId}` },
            { label: "Fix Wizard" },
          ]}
          title={plan ? plan.domain : `Scan ${scanId}`}
          mono
          description={plan?.headline}
        />
        <div className="flex flex-wrap gap-2.5">
          <Link href="/dashboard" className={getButtonClassName('secondary', 'sm')}>
            Back to Dashboard
          </Link>
          {plan?.domain ? (
            <Button
              size="sm"
              disabled={rescanMutation.isPending}
              onClick={() => void startRescan()}
            >
              <Radar className="h-4 w-4" aria-hidden="true" />
              <span>{rescanMutation.isPending ? 'Starting...' : 'Run Verification Rescan'}</span>
            </Button>
          ) : (
            <Link href="/" className={getButtonClassName('primary', 'sm')}>
              Run Verification Rescan
            </Link>
          )}
        </div>
      </div>

      {(rescanErr || copyErr) && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-body-sm text-on-error-container"
        >
          {rescanErr ?? copyErr}
        </div>
      )}

      {stepStatusMsg && (
        <Alert variant="success">{stepStatusMsg}</Alert>
      )}

      {stepErr && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-body-sm text-on-error-container"
        >
          {stepErr}
        </div>
      )}

      <div className="flex items-start gap-3 rounded-xl border border-warn/30 bg-warn-container p-4 text-body-sm text-on-warn-container">
        <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <span>
          <strong>Manual DNS control:</strong> Marking a step applied saves your progress (
          {confirmedCount}/{plan?.steps.length ?? 0} confirmed), but never modifies DNS
          on its own (the optional Cloudflare section below changes DNS only after you
          preview and confirm). Run a new real scan to technically verify fixes.
        </span>
      </div>

      {plan && plan.steps.length > 0 && (
        <FixWizardProgress steps={plan.steps} />
      )}

      {planContent}

      {plan && plan.steps.length > 0 && (
        <FixWizardOutcome
            steps={plan.steps}
            onRescan={() => void startRescan()}
            rescanPending={rescanMutation.isPending}
        />
      )}

      {plan?.dnsProvider && plan.steps.length > 0 && (
        <Card>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="max-w-xl">
              <label
                htmlFor="dns-provider"
                className="text-body-sm font-semibold text-on-surface"
              >
                Where is your DNS managed?
              </label>
              <Select
                id="dns-provider"
                value={providerOverride ?? plan.dnsProvider.selected}
                onChange={(e) =>
                  setProviderOverride(
                    e.target.value === plan.dnsProvider?.detected ? null : e.target.value,
                  )
                }
                className="mt-1.5 block w-full rounded-lg border border-outline bg-surface px-3 py-2 text-body text-on-surface"
              >
                {plan.dnsProvider.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                    {o.id === plan.dnsProvider?.detected && o.id !== 'generic' ? ' (detected)' : ''}
                  </option>
                ))}
              </Select>
              <p className="mt-1.5 text-caption text-on-surface-muted">
                {plan.dnsProvider.overridden
                  ? `You chose ${plan.dnsProvider.selectedLabel}. We detected ${plan.dnsProvider.detectedLabel}.`
                  : plan.dnsProvider.detectionReason}
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              {(['TXT', 'CSV', 'JSON'] as const).map((format) => (
                <DownloadButton
                  key={format}
                  path={`/fix-plans/by-scan/${encodeURIComponent(scanId)}/fix-pack?format=${format}${
                    providerOverride ? `&provider=${encodeURIComponent(providerOverride)}` : ''
                  }`}
                  fallbackFileName={`fix-pack-${plan.domain}.${format.toLowerCase()}`}
                  label={`Fix pack (${format})`}
                />
              ))}
            </div>
          </div>
        </Card>
      )}

      {plan && plan.steps.length > 0 && <EmailFixesCard scanId={scanId} />}

      {plan && plan.steps.length > 0 && (
        <details className="rounded-xl border border-outline-subtle bg-surface p-4">
          <summary className="cursor-pointer text-body font-semibold text-on-surface">
            Apply DNS changes with Cloudflare (optional)
          </summary>
          <div className="mt-4">
            <WizardCloudflareSection domainName={plan.domain} />
          </div>
        </details>
      )}

      {plan && plan.steps.length > 0 && <PlanChoiceStrip />}
    </div>
  );
}

export default function FixWizardPage() {
  const params = useParams<{ scanId: string }>();
  const scanId = params?.scanId ?? '';

  const user = useCurrentUser();
  return (
    <FixWizardContent scanId={scanId} userId={user.id} />
  );
}

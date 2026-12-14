'use client';

import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  GitCompareArrows,
  Wrench,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { StatusBadge } from '@/components/ui/badge';
import { Button, getButtonClassName } from '@/components/ui/button';
import { apiRequest } from '@/lib/api/client';
import { useDialogFocusTrap } from '@/lib/hooks/use-dialog-focus-trap';

export interface ScanComparisonSummary {
  scanId: string;
  domain: string;
  status: string;
  source: string;
  scoreTotal: number | null;
  scoreDelivery: number | null;
  scoreSecurity: number | null;
  grade: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface ScanComparisonFinding {
  id: string;
  title: string;
  severity: string;
  detail: string;
  checkType: string | null;
}

export interface ScanComparisonCheckRow {
  checkType: string;
  baselineStatus: string | null;
  targetStatus: string | null;
  baselineScore: number | null;
  targetScore: number | null;
  changed: boolean;
}

export interface ScanComparisonResponse {
  domain: string;
  baseline: ScanComparisonSummary;
  target: ScanComparisonSummary;
  deltas: {
    total: number | null;
    delivery: number | null;
    security: number | null;
  };
  findingsDiff: {
    resolved: ScanComparisonFinding[];
    added: ScanComparisonFinding[];
    unchanged: ScanComparisonFinding[];
  };
  checkMatrix: ScanComparisonCheckRow[];
}

type DiffTab = 'resolved' | 'added' | 'unchanged';

function DeltaPill({ delta }: Readonly<{ delta: number | null }>) {
  if (delta === null) {
    return (
      <span className="rounded-full bg-surface-muted px-2 py-0.5 font-mono text-caption font-semibold text-on-surface-muted">
        —
      </span>
    );
  }
  if (delta > 0) {
    return (
      <span className="rounded-full bg-pass-container px-2 py-0.5 font-mono text-caption font-semibold text-on-pass-container">
        +{delta} pts
      </span>
    );
  }
  if (delta < 0) {
    return (
      <span className="rounded-full bg-error-container px-2 py-0.5 font-mono text-caption font-semibold text-on-error-container">
        {delta} pts
      </span>
    );
  }
  return (
    <span className="rounded-full bg-surface-muted px-2 py-0.5 font-mono text-caption font-semibold text-on-surface-muted">
      0 pts
    </span>
  );
}

function ScoreDeltaCard({
  label,
  prevScore,
  nextScore,
  prevGrade,
  nextGrade,
  delta,
}: Readonly<{
  label: string;
  prevScore: number | null;
  nextScore: number | null;
  prevGrade?: string | null;
  nextGrade?: string | null;
  delta: number | null;
}>) {
  return (
    <div className="rounded-xl border border-outline-subtle bg-surface-subtle p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
          {label}
        </span>
        <DeltaPill delta={delta} />
      </div>
      <div className="mt-2 flex items-center gap-2 font-mono text-body font-bold text-on-surface">
        <span>
          {prevScore ?? '—'}
          {prevGrade ? ` (${prevGrade})` : ''}
        </span>
        <ArrowRight className="h-3.5 w-3.5 text-on-surface-muted" aria-hidden="true" />
        <span>
          {nextScore ?? '—'}
          {nextGrade ? ` (${nextGrade})` : ''}
        </span>
      </div>
    </div>
  );
}

function FindingDiffList({
  items,
  variant,
  emptyText,
}: Readonly<{
  items: ScanComparisonFinding[];
  variant: DiffTab;
  emptyText: string;
}>) {
  if (items.length === 0) {
    return (
      <p className="rounded-lg border border-outline-subtle bg-surface-subtle p-4 text-body-sm text-on-surface-muted">
        {emptyText}
      </p>
    );
  }

  const cardClass = {
    resolved: 'border-pass/30 bg-pass-container/40',
    added: 'border-error/30 bg-error-container/40',
    unchanged: 'border-outline-subtle bg-surface-subtle',
  }[variant];

  return (
    <div className="space-y-2.5">
      {items.map((f) => (
        <div key={f.id} className={`rounded-lg border p-3.5 ${cardClass}`}>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={f.severity} />
            {f.checkType && (
              <span className="rounded bg-surface px-2 py-0.5 font-mono text-caption font-semibold text-on-surface-subtle">
                {f.checkType}
              </span>
            )}
            <span className="text-body-sm font-semibold text-on-surface">
              {f.title}
            </span>
          </div>
          {f.detail && (
            <p className="mt-1.5 text-caption leading-relaxed text-on-surface-subtle">
              {f.detail}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

export function ScanComparisonDrawer({
  open,
  baselineScanId,
  targetScanId,
  onSwap,
  onClose,
}: Readonly<{
  open: boolean;
  baselineScanId: string | null;
  targetScanId: string | null;
  onSwap: () => void;
  onClose: () => void;
}>) {
  const [activeTab, setActiveTab] = useState<DiffTab>('resolved');
  const [mounted, setMounted] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useDialogFocusTrap(open && mounted, drawerRef, onClose);

  const compareQuery = useQuery({
    queryKey: ['scan-compare', baselineScanId, targetScanId],
    enabled: Boolean(open && baselineScanId && targetScanId),
    queryFn: () =>
      apiRequest<ScanComparisonResponse>(
        `/scans/compare?baselineScanId=${encodeURIComponent(
          baselineScanId ?? '',
        )}&targetScanId=${encodeURIComponent(targetScanId ?? '')}`,
      ),
  });

  if (!open || !mounted) return null;

  const data = compareQuery.data;
  const resolvedCount = data?.findingsDiff.resolved.length ?? 0;
  const addedCount = data?.findingsDiff.added.length ?? 0;
  const unchangedCount = data?.findingsDiff.unchanged.length ?? 0;

  return createPortal(
    <div
      data-modal-portal="true"
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
      role="presentation"
      onClick={onClose}
    >
      <div
        ref={drawerRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="compare-drawer-title"
        className="flex h-full w-full max-w-2xl flex-col border-l border-outline-subtle bg-surface shadow-2xl outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header */}
        <div className="border-b border-outline-subtle bg-surface px-6 py-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <GitCompareArrows
                className="h-5 w-5 text-primary"
                aria-hidden="true"
              />
              <h2
                id="compare-drawer-title"
                className="font-mono text-[18px] font-bold text-on-surface"
              >
                {data?.domain ?? 'Scan Comparison'}
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={compareQuery.isLoading}
                onClick={onSwap}
              >
                <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Swap</span>
              </Button>
              <button
                type="button"
                aria-label="Close comparison drawer"
                onClick={onClose}
                className="rounded-lg p-1.5 text-on-surface-muted hover:bg-surface-subtle hover:text-on-surface"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {data && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-caption">
              <span className="rounded-md bg-surface-muted px-2.5 py-1 font-mono text-on-surface">
                Baseline: {new Date(data.baseline.createdAt).toLocaleDateString()}{' '}
                {data.baseline.grade ? `(${data.baseline.grade})` : ''}
              </span>
              <ArrowRight
                className="h-3.5 w-3.5 text-on-surface-muted"
                aria-hidden="true"
              />
              <span className="rounded-md bg-primary-container px-2.5 py-1 font-mono font-semibold text-on-primary-container">
                Target: {new Date(data.target.createdAt).toLocaleDateString()}{' '}
                {data.target.grade ? `(${data.target.grade})` : ''}
              </span>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {compareQuery.isLoading && (
            <p className="text-body-sm text-on-surface-muted">
              Comparing scan results...
            </p>
          )}

          {compareQuery.error && (
            <div
              role="alert"
              className="rounded-lg border border-error/30 bg-error-container p-4 text-body-sm text-on-error-container"
            >
              {compareQuery.error instanceof Error
                ? compareQuery.error.message
                : 'Unable to compare the selected scans.'}
            </div>
          )}

          {data && (
            <>
              {/* Score Deltas */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <ScoreDeltaCard
                  label="Total Score"
                  prevScore={data.baseline.scoreTotal}
                  nextScore={data.target.scoreTotal}
                  prevGrade={data.baseline.grade}
                  nextGrade={data.target.grade}
                  delta={data.deltas.total}
                />
                <ScoreDeltaCard
                  label="Email Delivery"
                  prevScore={data.baseline.scoreDelivery}
                  nextScore={data.target.scoreDelivery}
                  delta={data.deltas.delivery}
                />
                <ScoreDeltaCard
                  label="Domain Security"
                  prevScore={data.baseline.scoreSecurity}
                  nextScore={data.target.scoreSecurity}
                  delta={data.deltas.security}
                />
              </div>

              {/* Findings Diff */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 border-b border-outline-subtle pb-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab('resolved')}
                    className={`rounded-lg px-3 py-1.5 text-caption font-semibold transition-colors ${
                      activeTab === 'resolved'
                        ? 'bg-pass-container text-on-pass-container'
                        : 'text-on-surface-muted hover:bg-surface-subtle'
                    }`}
                  >
                    Resolved ({resolvedCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('added')}
                    className={`rounded-lg px-3 py-1.5 text-caption font-semibold transition-colors ${
                      activeTab === 'added'
                        ? 'bg-error-container text-on-error-container'
                        : 'text-on-surface-muted hover:bg-surface-subtle'
                    }`}
                  >
                    New Issues ({addedCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('unchanged')}
                    className={`rounded-lg px-3 py-1.5 text-caption font-semibold transition-colors ${
                      activeTab === 'unchanged'
                        ? 'bg-surface-muted text-on-surface'
                        : 'text-on-surface-muted hover:bg-surface-subtle'
                    }`}
                  >
                    Unchanged ({unchangedCount})
                  </button>
                </div>

                {activeTab === 'resolved' && (
                  <FindingDiffList
                    items={data.findingsDiff.resolved}
                    variant="resolved"
                    emptyText="No findings were resolved between these two scans."
                  />
                )}
                {activeTab === 'added' && (
                  <FindingDiffList
                    items={data.findingsDiff.added}
                    variant="added"
                    emptyText="No new issues appeared in the target scan."
                  />
                )}
                {activeTab === 'unchanged' && (
                  <FindingDiffList
                    items={data.findingsDiff.unchanged}
                    variant="unchanged"
                    emptyText="No unchanged findings across these two scans."
                  />
                )}
              </section>

              {/* Check-by-Check Matrix */}
              <section className="space-y-2.5">
                <h3 className="text-body-sm font-semibold uppercase tracking-wide text-on-surface-muted">
                  Check-by-Check Matrix
                </h3>
                <div className="overflow-x-auto rounded-xl border border-outline-subtle">
                  <table className="w-full min-w-[26rem] text-left text-caption">
                    <caption className="sr-only">Check-by-check status in the baseline and target scans</caption>
                    <thead className="border-b border-outline-subtle bg-surface-subtle text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                      <tr>
                        <th scope="col" className="px-4 py-2.5">Check</th>
                        <th scope="col" className="px-4 py-2.5">Baseline</th>
                        <th scope="col" className="px-4 py-2.5">Target</th>
                        <th scope="col" className="px-4 py-2.5 text-right">Change</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-subtle">
                      {data.checkMatrix.map((row) => (
                        <tr key={row.checkType}>
                          <td className="break-words px-4 py-2.5 font-mono font-semibold text-on-surface">
                            {row.checkType}
                          </td>
                          <td className="px-4 py-2.5">
                            {row.baselineStatus ? (
                              <StatusBadge status={row.baselineStatus} />
                            ) : (
                              <span className="text-on-surface-muted">—</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5">
                            {row.targetStatus ? (
                              <StatusBadge status={row.targetStatus} />
                            ) : (
                              <span className="text-on-surface-muted">—</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            {row.changed ? (
                              <span className="inline-flex items-center gap-1 font-semibold text-primary">
                                <CheckCircle2
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                                Changed
                              </span>
                            ) : (
                              <span className="text-on-surface-muted">
                                Same
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-outline-subtle bg-surface px-6 py-4">
          {targetScanId ? (
            <Link
              href={`/dashboard/fix-wizard/${targetScanId}`}
              className={getButtonClassName('primary', 'sm')}
            >
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Open Fix Wizard</span>
            </Link>
          ) : (
            <span />
          )}
          <Button size="sm" variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

'use client';

import {
PublicScanCheck
} from '@/types/public-scan';
import { CheckRow } from './check-row';
import { CheckFilterTab } from './report-shared';

export function DiagnosticChecksSection({
  totalCount,
  attentionChecks,
  passedChecks,
  allChecks,
  activeTab,
  onSelectTab,
  expandedChecks,
  onToggleCheck,
}: Readonly<{
  totalCount: number;
  attentionChecks: PublicScanCheck[];
  passedChecks: PublicScanCheck[];
  allChecks: PublicScanCheck[];
  activeTab: CheckFilterTab;
  onSelectTab: (tab: CheckFilterTab) => void;
  expandedChecks: Set<string>;
  onToggleCheck: (checkType: string) => void;
}>) {
  let visibleChecks = allChecks;
  if (activeTab === 'attention') visibleChecks = attentionChecks;
  else if (activeTab === 'passed') visibleChecks = passedChecks;

  const tabs: Array<{ id: CheckFilterTab; label: string }> = [
    { id: 'attention', label: `Needs attention (${attentionChecks.length})` },
    { id: 'passed', label: `Passed (${passedChecks.length})` },
    { id: 'all', label: `All (${totalCount})` },
  ];

  let checksContent: React.ReactNode;
  if (totalCount === 0) {
    checksContent = (
      <div className="p-6 text-body text-on-surface-muted">
        No check records were persisted for this scan.
      </div>
    );
  } else if (visibleChecks.length === 0) {
    checksContent = (
      <div className="p-6 text-body text-on-surface-muted">No checks in this category.</div>
    );
  } else {
    checksContent = visibleChecks.map((check) => (
      <CheckRow
        key={check.checkType}
        check={check}
        expanded={expandedChecks.has(check.checkType)}
        onToggle={() => onToggleCheck(check.checkType)}
      />
    ));
  }

  return (
    <section aria-labelledby="checks-heading" className="flex flex-col gap-3">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <h2
          id="checks-heading"
          className="text-[18px] font-semibold leading-[26px] text-on-surface"
        >
          Diagnostic checks ({totalCount})
        </h2>

        {totalCount > 0 && (
          <div
            role="tablist"
            aria-label="Filter checks"
            className="inline-flex self-start rounded-full border border-outline-subtle bg-surface-muted p-1 sm:self-auto print:hidden"
          >
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => onSelectTab(tab.id)}
                className={`cursor-pointer rounded-full px-3.5 py-1 text-caption font-semibold transition-colors ${
                  activeTab === tab.id
                    ? 'bg-surface text-on-surface shadow-sm'
                    : 'text-on-surface-muted hover:text-on-surface'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="divide-y divide-outline-subtle overflow-hidden rounded-xl border border-outline-subtle bg-surface">
        {checksContent}
      </div>
    </section>
  );
}


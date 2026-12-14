'use client';

import { useState } from 'react';
import { Card } from '@/components/ui/card';
import { DIAGNOSTIC_CHECKS } from '@/lib/constants/checks';

type CheckFilter = 'ALL' | 'DELIVERY' | 'SECURITY';

const EMAIL_ESSENTIALS = new Set(['MX', 'SPF', 'DKIM', 'DMARC']);

export function ChecksCoverageGrid() {
  const [filter, setFilter] = useState<CheckFilter>('ALL');

  const deliveryCount = DIAGNOSTIC_CHECKS.filter(
    (c) => c.category === 'DELIVERY',
  ).length;
  const securityCount = DIAGNOSTIC_CHECKS.filter(
    (c) => c.category === 'SECURITY',
  ).length;

  const visibleChecks =
    filter === 'ALL'
      ? DIAGNOSTIC_CHECKS
      : DIAGNOSTIC_CHECKS.filter((c) => c.category === filter);

  const tabs: Array<{ id: CheckFilter; label: string }> = [
    { id: 'ALL', label: `All (${DIAGNOSTIC_CHECKS.length})` },
    { id: 'DELIVERY', label: `Delivery (${deliveryCount})` },
    { id: 'SECURITY', label: `Security (${securityCount})` },
  ];

  const emailEssentials =
    filter === 'ALL'
      ? visibleChecks.filter((check) => EMAIL_ESSENTIALS.has(check.checkType))
      : [];
  const additionalChecks =
    filter === 'ALL'
      ? visibleChecks.filter((check) => !EMAIL_ESSENTIALS.has(check.checkType))
      : visibleChecks;

  const renderCheckCard = (
    check: (typeof DIAGNOSTIC_CHECKS)[number],
    essential = false,
  ) => (
    <Card
      key={check.checkType}
      className={`flex h-full flex-col gap-2 ${
        essential ? 'border-primary/30 bg-primary-container' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h4 className="text-h3 font-semibold text-on-surface">
            {check.label}
          </h4>
          <p className="font-mono text-caption text-on-surface-muted">
            {check.recordHint}
          </p>
        </div>
        <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-caption font-semibold uppercase text-on-surface-muted">
          {check.category}
        </span>
      </div>
      <p className="text-body text-on-surface-subtle">{check.description}</p>
    </Card>
  );

  return (
    <div className="flex flex-col gap-6">
      <div
        role="tablist"
        aria-label="Filter checks by category"
        className="inline-flex self-start rounded-full border border-outline-subtle bg-surface-muted p-0.5"
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={filter === tab.id}
            onClick={() => setFilter(tab.id)}
            className={`cursor-pointer rounded-full px-3.5 py-1.5 text-caption font-semibold transition-colors ${
              filter === tab.id
                ? 'bg-surface text-on-surface shadow-sm'
                : 'text-on-surface-muted hover:text-on-surface'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {filter === 'ALL' && (
        <section aria-labelledby="email-essentials-heading">
          <div className="mb-3">
            <h3
              id="email-essentials-heading"
              className="text-[18px] font-semibold text-on-surface"
            >
              Email essentials
            </h3>
            <p className="mt-1 text-body-sm text-on-surface-muted">
              The core records for sending and receiving store email.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {emailEssentials.map((check) => renderCheckCard(check, true))}
          </div>
        </section>
      )}

      <section aria-labelledby="additional-checks-heading">
        {filter === 'ALL' ? (
          <div className="mb-3">
            <h3
              id="additional-checks-heading"
              className="text-[18px] font-semibold text-on-surface"
            >
              Additional domain checks
            </h3>
            <p className="mt-1 text-body-sm text-on-surface-muted">
              Other signals that can affect domain and email security.
            </p>
          </div>
        ) : (
          <h3
            id="additional-checks-heading"
            className="sr-only"
          >
            {filter === 'DELIVERY' ? 'Delivery checks' : 'Security checks'}
          </h3>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {additionalChecks.map((check) => renderCheckCard(check))}
        </div>
      </section>
    </div>
  );
}

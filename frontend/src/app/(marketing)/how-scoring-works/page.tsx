import {
  AlertCircle,
  AlertTriangle,
  BadgeCheck,
  Calculator,
  CheckCircle2,
  History,
  Info,
} from 'lucide-react';
import type { Metadata } from 'next';
import { PublicFooter } from '@/components/layout/public-footer';
import { PublicNavbar } from '@/components/layout/public-navbar';
import { DomainScanForm } from '@/features/scanner/components/domain-scan-form';

export const metadata: Metadata = {
  title: 'How Domain Scoring Works — DomainPulse',
  description:
    'Learn how DomainPulse separates check severity from points earned, handles unassessed checks, and weights email delivery and domain security.',
};

interface WeightRow {
  name: string;
  maxPoints: number | null;
  rule: string;
}

const DELIVERY_ROWS: WeightRow[] = [
  {
    name: 'MX',
    maxPoints: 30,
    rule: 'Full points when valid mail exchanger records are published; 0 if missing.',
  },
  {
    name: 'Blocklists',
    maxPoints: 10,
    rule: 'Full points when clean; 0 if listed on checked spam blocklists.',
  },
  {
    name: 'MTA-STS',
    maxPoints: 5,
    rule: '0 if missing or invalid, 3 if in testing mode, 5 if enforced.',
  },
  {
    name: 'TLS-RPT',
    maxPoints: null,
    rule: 'Recommendation only — excluded from the score denominator.',
  },
];

const SECURITY_ROWS: WeightRow[] = [
  {
    name: 'DMARC',
    maxPoints: 30,
    rule: '0 if missing, 15 in monitoring mode (p=none), 30 for quarantine or reject.',
  },
  {
    name: 'SPF',
    maxPoints: 25,
    rule: 'Full points for a valid single record within the 10-lookup limit; 0 if missing.',
  },
  {
    name: 'DKIM',
    maxPoints: 20,
    rule: 'Full points when a valid key is found; excluded as Not Assessed if custom selector is unconfirmed.',
  },
  {
    name: 'Domain Expiry',
    maxPoints: 5,
    rule: 'Full points when registration has healthy renewal headroom.',
  },
  {
    name: 'Forgotten Services',
    maxPoints: 5,
    rule: 'Full points when no dangling subdomain CNAME records are detected.',
  },
  {
    name: 'Lookalike Domains',
    maxPoints: 5,
    rule: '5 if clear; when INFO is shown, treated as Not scored.',
  },
  {
    name: 'DNSSEC',
    maxPoints: 3,
    rule: '0 if unsigned, 3 if signed and validated; 0 if broken (FAIL).',
  },
  {
    name: 'CAA',
    maxPoints: 2,
    rule: '0 if missing, 2 if valid CAA records are published.',
  },
];

const GRADE_SCALE = [
  { grade: 'A', range: '90–100', tone: 'bg-pass-container text-on-pass-container' },
  { grade: 'B', range: '80–89', tone: 'bg-pass-container text-on-pass-container' },
  { grade: 'C', range: '70–79', tone: 'bg-warn-container text-on-warn-container' },
  { grade: 'D', range: '60–69', tone: 'bg-warn-container text-on-warn-container' },
  { grade: 'E', range: '50–59', tone: 'bg-error-container text-on-error-container' },
  { grade: 'F', range: '<50', tone: 'bg-error-container text-on-error-container' },
];

export default function HowScoringWorksPage() {
  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle text-on-surface">
      <PublicNavbar />

      <main className="flex-1 py-10 sm:py-14">
        <div className="mx-auto flex max-w-6xl flex-col gap-12 px-4 sm:px-6 md:px-8">
          {/* 1. Hero Header + Formula Callout */}
          <section
            aria-label="Scoring overview"
            className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12"
          >
            <div className="flex flex-col gap-4 lg:col-span-7">
              <div className="inline-flex items-center gap-1.5 self-start rounded-full bg-primary-container px-3 py-1 font-mono text-[12px] font-medium text-on-primary-container">
                <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Scoring Rules v1.1.0</span>
              </div>
              <h1 className="text-balance font-display text-[32px] font-bold leading-[40px] tracking-[-0.25px] text-on-surface sm:text-[48px] sm:leading-[56px] sm:tracking-[-0.5px]">
                How Domain Scoring Works
              </h1>
              <p className="max-w-prose text-pretty text-[15px] leading-[22px] text-on-surface-subtle sm:text-[18px] sm:leading-[28px]">
                We separate finding severity from points earned so missing
                optional controls never look like partial protection, and
                unassessed checks never count against you.
              </p>
            </div>

            <div className="flex flex-col gap-4 rounded-xl border border-outline-subtle bg-surface p-6 lg:col-span-5">
              <div className="flex items-center gap-2 text-on-surface">
                <Calculator
                  className="h-[18px] w-[18px] text-primary"
                  aria-hidden="true"
                />
                <span className="text-[13px] font-semibold tracking-[0.1px]">
                  Scoring Formula
                </span>
              </div>
              <div className="rounded-lg border border-outline-subtle bg-surface-subtle p-4 font-mono text-[14px] font-medium leading-[20px] text-on-surface">
                Total Score = Points Earned ÷ Max Points of Assessed Checks
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[13px] text-on-surface-muted">
                  Example scan result
                </span>
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-primary-container px-3 py-1 font-mono text-[12px] font-medium tabular-nums text-on-primary-container">
                  89/100 • 10 of 12 checks assessed
                </span>
              </div>
            </div>
          </section>

          {/* 2. Status vs. Points Earned */}
          <section
            aria-label="Status versus points earned"
            className="flex flex-col gap-5"
          >
            <div className="flex flex-col gap-1">
              <h2 className="font-display text-[24px] font-semibold leading-[32px] tracking-[-0.15px] text-on-surface">
                Status vs. Points Earned
              </h2>
              <p className="text-[15px] leading-[22px] text-on-surface-muted">
                Every check reports a clear status badge alongside the exact
                points it contributes to your score.
              </p>
            </div>

            <div className="grid grid-cols-1 items-stretch gap-5 sm:grid-cols-2 lg:grid-cols-4">
              <article className="flex h-full flex-col gap-3 rounded-xl border border-outline-subtle bg-surface p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-pass-container px-2.5 py-0.5 font-mono text-[12px] font-medium text-on-pass-container">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>PASS</span>
                  </span>
                </div>
                <h3 className="text-[15px] font-semibold text-on-surface">
                  Full points
                </h3>
                <p className="text-pretty text-[13px] leading-[18px] text-on-surface-subtle">
                  Confirmed working protection (e.g., DMARC reject, MTA-STS
                  enforce).
                </p>
              </article>

              <article className="flex h-full flex-col gap-3 rounded-xl border border-outline-subtle bg-surface p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-warn-container px-2.5 py-0.5 font-mono text-[12px] font-medium text-on-warn-container">
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>WARN</span>
                  </span>
                </div>
                <h3 className="text-[15px] font-semibold text-on-surface">
                  0 or partial points
                </h3>
                <p className="text-pretty text-[13px] leading-[18px] text-on-surface-subtle">
                  Only earns partial credit when real partial protection exists
                  (e.g., DMARC <span className="font-mono">p=none</span> 15/30,
                  MTA-STS testing 3/5). Confirmed missing records (missing
                  MTA-STS, unsigned DNSSEC, missing CAA) keep WARN status but
                  earn 0 points.
                </p>
              </article>

              <article className="flex h-full flex-col gap-3 rounded-xl border border-outline-subtle bg-surface p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-error-container px-2.5 py-0.5 font-mono text-[12px] font-medium text-on-error-container">
                    <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>FAIL</span>
                  </span>
                </div>
                <h3 className="text-[15px] font-semibold text-on-surface">
                  0 points
                </h3>
                <p className="text-pretty text-[13px] leading-[18px] text-on-surface-subtle">
                  Missing core control or broken configuration (e.g., no MX,
                  broken DNSSEC).
                </p>
              </article>

              <article className="flex h-full flex-col gap-3 rounded-xl border border-outline-subtle bg-surface p-5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center rounded-full bg-unassessed-container px-2 py-0.5 font-mono text-[11px] font-medium text-on-unassessed-container">
                    NOT ASSESSED
                  </span>
                  <span className="inline-flex items-center rounded-full bg-unassessed-container px-2 py-0.5 font-mono text-[11px] font-medium text-on-unassessed-container">
                    ERROR
                  </span>
                  <span className="inline-flex items-center rounded-full bg-primary-container px-2 py-0.5 font-mono text-[11px] font-medium text-on-primary-container">
                    INFO
                  </span>
                </div>
                <h3 className="text-[15px] font-semibold text-on-surface">
                  Excluded from denominator
                </h3>
                <p className="text-pretty text-[13px] leading-[18px] text-on-surface-subtle">
                  Timeouts, skipped checks, or informational/reporting checks
                  (like TLS-RPT and Lookalike Domains) are shown as &ldquo;Not
                  scored&rdquo; and never penalize your score.
                </p>
              </article>
            </div>
          </section>

          {/* 3. Check Weights & Scoring Rules Table */}
          <section
            id="weights-table"
            aria-label="Check weights and scoring rules"
            className="flex flex-col gap-5 scroll-mt-[80px]"
          >
            <div className="flex flex-col gap-1">
              <h2 className="font-display text-[24px] font-semibold leading-[32px] tracking-[-0.15px] text-on-surface">
                Check Weights &amp; Scoring Rules
              </h2>
              <p className="text-[15px] leading-[22px] text-on-surface-muted">
                Checks are grouped into Email Delivery and Domain &amp; Email
                Security.
              </p>
            </div>

            <div className="overflow-hidden rounded-xl border border-outline-subtle bg-surface">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-outline-subtle bg-surface-subtle">
                      <th
                        scope="col"
                        className="px-6 py-3 text-[13px] font-semibold text-on-surface-muted"
                      >
                        Check
                      </th>
                      <th
                        scope="col"
                        className="px-6 py-3 text-[13px] font-semibold text-on-surface-muted"
                      >
                        Max Points
                      </th>
                      <th
                        scope="col"
                        className="px-6 py-3 text-[13px] font-semibold text-on-surface-muted"
                      >
                        Scoring Rule
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-subtle">
                    <tr className="bg-surface-subtle">
                      <td
                        colSpan={3}
                        className="px-6 py-2.5 text-[13px] font-semibold text-on-surface"
                      >
                        Email Delivery
                      </td>
                    </tr>
                    {DELIVERY_ROWS.map((row) => (
                      <tr key={row.name}>
                        <td className="px-6 py-3.5 text-[15px] font-semibold text-on-surface">
                          {row.name}
                        </td>
                        <td className="px-6 py-3.5">
                          {row.maxPoints !== null ? (
                            <span className="font-mono text-[14px] font-medium tabular-nums text-on-surface">
                              {row.maxPoints}
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-unassessed-container px-2.5 py-0.5 font-mono text-[12px] font-medium text-on-unassessed-container">
                              Not scored
                            </span>
                          )}
                        </td>
                        <td className="px-6 py-3.5 text-[13px] leading-[18px] text-on-surface-subtle">
                          {row.rule}
                        </td>
                      </tr>
                    ))}

                    <tr className="bg-surface-subtle">
                      <td
                        colSpan={3}
                        className="px-6 py-2.5 text-[13px] font-semibold text-on-surface"
                      >
                        Domain &amp; Email Security
                      </td>
                    </tr>
                    {SECURITY_ROWS.map((row) => (
                      <tr key={row.name}>
                        <td className="px-6 py-3.5 text-[15px] font-semibold text-on-surface">
                          {row.name}
                        </td>
                        <td className="px-6 py-3.5 font-mono text-[14px] font-medium tabular-nums text-on-surface">
                          {row.maxPoints}
                        </td>
                        <td className="px-6 py-3.5 text-[13px] leading-[18px] text-on-surface-subtle">
                          {row.rule}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-start gap-2.5 border-t border-outline-subtle bg-surface-subtle px-6 py-4">
                <Info
                  className="mt-0.5 h-[18px] w-[18px] shrink-0 text-primary"
                  aria-hidden="true"
                />
                <p className="text-[13px] leading-[18px] text-on-surface-subtle">
                  <strong className="font-semibold text-on-surface">
                    Note on sub-scores:
                  </strong>{' '}
                  SPF, DKIM, and DMARC contribute to both the Delivery and
                  Security sub-scores because they protect inbox placement and
                  prevent spoofing, without ever double-counting your Total
                  score.
                </p>
              </div>
            </div>
          </section>

          {/* 4. Grade Scale & Incomplete Assessments */}
          <section
            aria-label="Grades and scan coverage"
            className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-2"
          >
            <div className="flex h-full flex-col gap-4 rounded-xl border border-outline-subtle bg-surface p-6">
              <h2 className="font-display text-[18px] font-semibold leading-[26px] text-on-surface">
                Grade Scale (A–F)
              </h2>
              <p className="text-[13px] leading-[18px] text-on-surface-muted">
                Your overall percentage maps to a straightforward letter grade.
              </p>
              <div className="grid grid-cols-2 gap-3 pt-1 sm:grid-cols-3">
                {GRADE_SCALE.map((item) => (
                  <div
                    key={item.grade}
                    className={`flex items-center justify-between gap-2 rounded-lg px-3.5 py-2.5 ${item.tone}`}
                  >
                    <span className="font-display text-[18px] font-semibold">
                      {item.grade}
                    </span>
                    <span className="font-mono text-[12px] font-medium tabular-nums">
                      {item.range}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex h-full flex-col gap-4 rounded-xl border border-outline-subtle bg-surface p-6">
              <div className="flex items-center gap-2">
                <History
                  className="h-5 w-5 text-primary"
                  aria-hidden="true"
                />
                <h2 className="font-display text-[18px] font-semibold leading-[26px] text-on-surface">
                  Incomplete Assessments &amp; Rules Versioning
                </h2>
              </div>
              <p className="text-pretty text-[15px] leading-[22px] text-on-surface-subtle">
                If core checks (<span className="font-mono">MX</span>,{' '}
                <span className="font-mono">SPF</span>, or{' '}
                <span className="font-mono">DMARC</span>) encounter a DNS error
                or timeout, the overall score is withheld rather than guessed so
                you never receive a misleading grade.
              </p>
              <p className="text-pretty text-[15px] leading-[22px] text-on-surface-subtle">
                Every saved report records its{' '}
                <span className="font-mono">rulesVersion</span> (currently{' '}
                <span className="font-mono">v1.1.0</span>). Historical scans
                keep their original{' '}
                <span className="font-mono">rulesVersion</span> score so past
                results never shift unexpectedly when scoring weights evolve.
              </p>
            </div>
          </section>

          {/* 5. Bottom CTA Banner */}
          <section
            aria-label="Run a domain scan"
            className="flex flex-col justify-between gap-6 rounded-xl border border-outline-subtle bg-surface p-6 sm:p-8 md:flex-row md:items-center"
          >
            <div className="flex flex-col gap-1.5">
              <h2 className="font-display text-[24px] font-semibold leading-[32px] tracking-[-0.15px] text-on-surface">
                Ready to check your store&apos;s domain?
              </h2>
              <p className="text-[15px] leading-[22px] text-on-surface-muted">
                No account required. Get your full 12-check report in 15
                seconds.
              </p>
            </div>

            <div className="w-full md:w-auto md:min-w-[380px]">
              <DomainScanForm />
            </div>
          </section>
        </div>
      </main>

      <PublicFooter />
    </div>
  );
}

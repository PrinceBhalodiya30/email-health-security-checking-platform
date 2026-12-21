import {
  AlertCircle,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  History,
  Info,
} from "lucide-react";
import type { Metadata } from "next";
import { PublicFooter } from "@/components/layout/public-footer";
import { PublicNavbar } from "@/components/layout/public-navbar";
import { DomainScanForm } from "@/features/scanner/components/domain-scan-form";

export const metadata: Metadata = {
  alternates: { canonical: '/how-scoring-works' },
  title: "How Domain Scoring Works — Sendora",
  description:
    "Learn how Sendora separates check severity from points earned, handles unassessed checks, and weights email delivery and domain security.",
};

interface WeightRow {
  name: string;
  maxPoints: number | null;
  countsToward: string;
  rule: string;
}

const DELIVERY_ROWS: WeightRow[] = [
  {
    name: "MX",
    maxPoints: 20,
    countsToward: "Delivery",
    rule: "20 for valid mail servers that resolve; 12 if a checked mail host does not resolve, points to another name, or uses a private address; 0 if no MX records exist or none of the checked hosts resolve. A domain deliberately configured not to send or receive email with Null MX, SPF -all and DMARC reject gets full points.",
  },
  {
    name: "Blocklists",
    maxPoints: 8,
    countsToward: "Delivery",
    rule: "8 if not listed for abuse; 0 if listed. Addresses only in a range not meant to send mail directly, and provider outages or refused queries, don't reduce the score; if some providers are unavailable the check shows a warning and is left out of the score rather than shown as clean. Configured IPv4, IPv6, and domain-based blocklists are checked.",
  },
  {
    name: "MTA-STS",
    maxPoints: 4,
    countsToward: "Delivery",
    rule: "4 for a valid policy in enforce mode; 2 in testing mode or for a retrieved policy with a non-blocking warning; 0 if missing, switched off, invalid or listing different mail servers. Transient DNS/HTTP errors are not scored.",
  },
  {
    name: "TLS-RPT",
    maxPoints: null,
    countsToward: "Not scored",
    rule: "Recommendation only.",
  },
];

const SECURITY_ROWS: WeightRow[] = [
  {
    name: "DMARC",
    maxPoints: 20,
    countsToward: "Both",
    rule: "20 for quarantine or reject; 10 for monitoring only (p=none); about 11 to 19 if an enforcing policy applies to only part of your mail (pct below 100); 0 if missing, invalid or duplicated. Missing DMARC caps the overall score at 59 (Grade F); monitoring-only (p=none) caps the overall score at 79 (Grade C); a pct below 100 caps it at 89 (Grade B).",
  },
  {
    name: "SPF",
    maxPoints: 16,
    countsToward: "Both",
    rule: "16 for one valid record that ends with ~all or -all and stays within 10 lookups; 10 if valid but with problems (no all rule or nested lookup trouble); 0 if missing, invalid, duplicated, over the limit or +all.",
  },
  {
    name: "DKIM",
    maxPoints: 14,
    countsToward: "Both",
    rule: "14 when a valid key is found (a 1024-bit key is accepted; 2048 is recommended); 7 for testing mode or revoked keys; not scored if none of the selector names we checked finds a key (DKIM could not be verified, not failed), in which case the overall score is capped at 89 (Grade B) until you verify your selector.",
  },
  {
    name: "Domain Expiry",
    maxPoints: 4,
    countsToward: "Security",
    rule: "4 with more than 30 days left; 2 with 1 to 30 days; 0 if expired or less than one full day remains.",
  },
  {
    name: "TLS Certificate",
    maxPoints: 4,
    countsToward: "Security",
    rule: "4 when the website certificate is trusted with more than 30 days left, http:// redirects to https://, HSTS is sent, and every mail server we could test offers STARTTLS with TLS 1.2 or newer; 2 when any of those needs attention; 0 if the certificate is expired or untrusted. Mail-server tests that cannot run because port 25 is blocked are shown as Skipped and never lower the score.",
  },
  {
    name: "Forgotten Services",
    maxPoints: 3,
    countsToward: "Security",
    rule: "3 if no broken records are found in the sample of common and discovered subdomain names we check; 1 if one or more are suspected.",
  },
  {
    name: "Lookalike Domains",
    maxPoints: 3,
    countsToward: "Security",
    rule: "3 if no active DNS signals are found in the bounded sample; not scored when similar domains show active signals.",
  },
  {
    name: "DNSSEC",
    maxPoints: 2,
    countsToward: "Security",
    rule: "2 if signed and valid; 0 if unsigned or broken.",
  },
  {
    name: "CAA",
    maxPoints: 2,
    countsToward: "Security",
    rule: "2 if issue or issuewild records limit which companies can issue certificates; 0 otherwise.",
  },
];

const GRADE_SCALE = [
  {
    grade: "A",
    range: "90–100",
    tone: "bg-pass-container text-on-pass-container",
  },
  {
    grade: "B",
    range: "80–89",
    tone: "bg-pass-container text-on-pass-container",
  },
  {
    grade: "C",
    range: "70–79",
    tone: "bg-warn-container text-on-warn-container",
  },
  {
    grade: "D",
    range: "60–69",
    tone: "bg-warn-container text-on-warn-container",
  },
  {
    grade: "E",
    range: "50–59",
    tone: "bg-error-container text-on-error-container",
  },
  {
    grade: "F",
    range: "<50",
    tone: "bg-error-container text-on-error-container",
  },
];

export default function HowScoringWorksPage() {
  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle text-on-surface">
      <PublicNavbar />

      <main
        id="main-content"
        tabIndex={-1}
        className="outline-none flex-1 py-10 sm:py-14"
      >
        <div className="mx-auto flex max-w-6xl flex-col gap-12 px-4 sm:px-6 md:px-8">
          {/* 1. Hero Header + Formula Callout */}
          <section
            aria-label="Scoring overview"
            className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12"
          >
            <div className="flex flex-col gap-4 lg:col-span-7">
              <h1 className="text-balance font-display text-[32px] font-bold leading-[40px] tracking-[-0.25px] text-on-surface sm:text-[48px] sm:leading-[56px] sm:tracking-[-0.5px]">
                How Domain Scoring Works
              </h1>
              <p className="max-w-prose text-pretty text-body leading-[22px] text-on-surface-subtle sm:text-[18px] sm:leading-[28px]">
                Your score shows how much of your email protection we could
                confirm. Checks we couldn&apos;t assess never count against you.
              </p>
            </div>

            <div className="flex flex-col gap-4 rounded-xl border border-outline-subtle bg-surface p-6 lg:col-span-5">
              <div className="flex items-center gap-2 text-on-surface">
                <Calculator
                  className="h-[18px] w-[18px] text-primary"
                  aria-hidden="true"
                />
                <span className="text-body-sm font-semibold tracking-[0.1px]">
                  Scoring Formula
                </span>
              </div>
              <div className="rounded-lg border border-outline-subtle bg-surface-subtle p-4 font-mono text-body font-medium leading-[20px] text-on-surface">
                Score = points earned ÷ points available × 100
              </div>
              <p className="text-pretty text-body-sm text-on-surface-subtle">
                Only checks we could score count. The points available change
                from scan to scan.
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-body-sm text-on-surface-muted">
                  Example, not your result:
                </span>
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-primary-container px-3 py-1 font-mono text-caption font-medium tabular-nums text-on-primary-container">
                  89/100, 11 of 13 checks completed.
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
              <p className="text-body leading-[22px] text-on-surface-muted">
                Checks completed = checks that returned Pass, Warning or Fail.
                TLS-RPT is completed but not scored.
              </p>
            </div>

            <div className="grid grid-cols-1 items-stretch gap-5 sm:grid-cols-2 lg:grid-cols-4">
              <article className="flex h-full flex-col gap-3 rounded-xl border border-outline-subtle bg-surface p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-pass-container px-2.5 py-0.5 font-mono text-caption font-medium text-on-pass-container">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>PASS</span>
                  </span>
                </div>
                <h3 className="text-body font-semibold text-on-surface">
                  Full points
                </h3>
                <p className="text-pretty text-body-sm leading-[18px] text-on-surface-subtle">
                  Pass = full points.
                </p>
              </article>

              <article className="flex h-full flex-col gap-3 rounded-xl border border-outline-subtle bg-surface p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-warn-container px-2.5 py-0.5 font-mono text-caption font-medium text-on-warn-container">
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>WARNING</span>
                  </span>
                </div>
                <h3 className="text-body font-semibold text-on-surface">
                  Partial or zero points
                </h3>
                <p className="text-pretty text-body-sm leading-[18px] text-on-surface-subtle">
                  Warning = partial or zero points, depending on the finding.
                </p>
              </article>

              <article className="flex h-full flex-col gap-3 rounded-xl border border-outline-subtle bg-surface p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-error-container px-2.5 py-0.5 font-mono text-caption font-medium text-on-error-container">
                    <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>FAIL</span>
                  </span>
                </div>
                <h3 className="text-body font-semibold text-on-surface">
                  0 points
                </h3>
                <p className="text-pretty text-body-sm leading-[18px] text-on-surface-subtle">
                  Fail = 0 points.
                </p>
              </article>

              <article className="flex h-full flex-col gap-3 rounded-xl border border-outline-subtle bg-surface p-5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center rounded-full bg-unassessed-container px-2 py-0.5 font-mono text-caption font-medium text-on-unassessed-container">
                    NOT ASSESSED
                  </span>
                  <span className="inline-flex items-center rounded-full bg-unassessed-container px-2 py-0.5 font-mono text-caption font-medium text-on-unassessed-container">
                    ERROR
                  </span>
                  <span className="inline-flex items-center rounded-full bg-primary-container px-2 py-0.5 font-mono text-caption font-medium text-on-primary-container">
                    INFO
                  </span>
                </div>
                <h3 className="text-body font-semibold text-on-surface">
                  Not scored
                </h3>
                <p className="text-pretty text-body-sm leading-[18px] text-on-surface-subtle">
                  Not assessed, Error and Info = not scored.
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
              <p className="text-body leading-[22px] text-on-surface-muted">
                Checks are grouped into Email Delivery and Domain &amp; Email
                Security.
              </p>
            </div>

            <div className="overflow-hidden rounded-xl border border-outline-subtle bg-surface">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left max-md:[&_tbody]:block max-md:[&_td]:block max-md:[&_td]:!px-4 max-md:[&_td]:!py-1 max-md:[&_thead]:sr-only max-md:[&_tr]:block max-md:[&_tr]:py-2 max-md:[&_td[data-label]]:before:block max-md:[&_td[data-label]]:before:text-caption max-md:[&_td[data-label]]:before:font-semibold max-md:[&_td[data-label]]:before:text-on-surface-muted max-md:[&_td[data-label]]:before:content-[attr(data-label)]">
                  <thead>
                    <tr className="border-b border-outline-subtle bg-surface-subtle">
                      <th
                        scope="col"
                        className="px-6 py-3 text-body-sm font-semibold text-on-surface-muted"
                      >
                        Check
                      </th>
                      <th
                        scope="col"
                        className="px-6 py-3 text-body-sm font-semibold text-on-surface-muted"
                      >
                        Max Points
                      </th>
                      <th
                        scope="col"
                        className="whitespace-nowrap px-6 py-3 text-body-sm font-semibold text-on-surface-muted"
                      >
                        Counts Toward
                      </th>
                      <th
                        scope="col"
                        className="px-6 py-3 text-body-sm font-semibold text-on-surface-muted"
                      >
                        How Points Work
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-subtle">
                    <tr className="bg-surface-subtle">
                      <td
                        colSpan={4}
                        className="px-6 py-2.5 text-body-sm font-semibold text-on-surface"
                      >
                        Email Delivery
                      </td>
                    </tr>
                    {DELIVERY_ROWS.map((row) => (
                      <tr key={row.name}>
                        <td
                          data-label="Check"
                          className="px-6 py-3.5 text-body font-semibold text-on-surface"
                        >
                          {row.name}
                        </td>
                        <td data-label="Max points" className="px-6 py-3.5">
                          {row.maxPoints !== null ? (
                            <span className="font-mono text-body font-medium tabular-nums text-on-surface">
                              {row.maxPoints}
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-unassessed-container px-2.5 py-0.5 font-mono text-caption font-medium text-on-unassessed-container">
                              Not scored
                            </span>
                          )}
                        </td>
                        <td
                          data-label="Counts toward"
                          className="px-6 py-3.5 text-body-sm text-on-surface-subtle"
                        >
                          {row.countsToward}
                        </td>
                        <td
                          data-label="How points work"
                          className="px-6 py-3.5 text-body-sm leading-[18px] text-on-surface-subtle"
                        >
                          {row.rule}
                        </td>
                      </tr>
                    ))}

                    <tr className="bg-surface-subtle">
                      <td
                        colSpan={4}
                        className="px-6 py-2.5 text-body-sm font-semibold text-on-surface"
                      >
                        Domain &amp; Email Security
                      </td>
                    </tr>
                    {SECURITY_ROWS.map((row) => (
                      <tr key={row.name}>
                        <td
                          data-label="Check"
                          className="px-6 py-3.5 text-body font-semibold text-on-surface"
                        >
                          {row.name}
                        </td>
                        <td
                          data-label="Max points"
                          className="px-6 py-3.5 font-mono text-body font-medium tabular-nums text-on-surface"
                        >
                          {row.maxPoints}
                        </td>
                        <td
                          data-label="Counts toward"
                          className="px-6 py-3.5 text-body-sm text-on-surface-subtle"
                        >
                          {row.countsToward}
                        </td>
                        <td
                          data-label="How points work"
                          className="px-6 py-3.5 text-body-sm leading-[18px] text-on-surface-subtle"
                        >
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
                <p className="text-body-sm leading-[18px] text-on-surface-subtle">
                  The weights add up to 100 points. Delivery is out of 82 and
                  Security out of 68. SPF, DKIM and DMARC count toward both but
                  only once toward the total.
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
              <p className="text-body-sm leading-[18px] text-on-surface-muted">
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
                    <span className="font-mono text-caption font-medium tabular-nums">
                      {item.range}
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-body-sm leading-[18px] text-on-surface-subtle">
                <strong>DMARC caps:</strong> Domains without a DMARC record are
                capped at <span className="font-mono">59</span> (Grade{" "}
                <span className="font-mono">F</span>). Domains in monitoring
                mode (<span className="font-mono">p=none</span>) are capped at{" "}
                <span className="font-mono">79</span> (Grade{" "}
                <span className="font-mono">C</span>). An enforcing policy that
                applies to only part of your mail (
                <span className="font-mono">pct</span> below 100) is capped at{" "}
                <span className="font-mono">89</span> (Grade{" "}
                <span className="font-mono">B</span>).
              </p>
              <p className="text-body-sm leading-[18px] text-on-surface-subtle">
                <strong>DKIM cap:</strong> DNS cannot list a domain&apos;s DKIM
                selectors, so when we do not find a DKIM key among the common
                selector names we report DKIM as not assessed (never as failed).
                Because that check is then left out of the score, we cap the
                overall score at <span className="font-mono">89</span> (Grade{" "}
                <span className="font-mono">B</span>) until you verify your
                selector with the DKIM selector tester. Intentional no-email
                domains (null MX) are exempt.
              </p>
            </div>

            <div className="flex h-full flex-col gap-4 rounded-xl border border-outline-subtle bg-surface p-6">
              <div className="flex items-center gap-2">
                <History className="h-5 w-5 text-primary" aria-hidden="true" />
                <h2 className="font-display text-[18px] font-semibold leading-[26px] text-on-surface">
                  Incomplete Assessments
                </h2>
              </div>
              <p className="text-pretty text-body leading-[22px] text-on-surface-subtle">
                If fewer than two core checks (
                <span className="font-mono">MX</span>,{" "}
                <span className="font-mono">SPF</span> or{" "}
                <span className="font-mono">DMARC</span>) can be scored, or any
                core check returns an error, we hold back the overall score
                instead of guessing. A score covers only the checks we could
                assess, so check the &ldquo;completed&rdquo; count.
              </p>
              <p className="text-pretty text-body leading-[22px] text-on-surface-subtle">
                Older reports keep their original scores.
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
              <p className="text-body leading-[22px] text-on-surface-muted">
                Run a scan to see your domain&apos;s email protection checks.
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

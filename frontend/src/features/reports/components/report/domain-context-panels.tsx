'use client';

import {
describeDnsProvider,
getSpoofRiskExample
} from '@/features/reports/utils/check-evidence-mapper';
import {
DomainBasicsSummary
} from '@/types/public-scan';
import {
AlertTriangle,
Globe,
Server
} from 'lucide-react';
import { useState } from 'react';
import { AccordionChevron,CopyTextButton,DKIM_UNASSESSED_DETAIL,DKIM_UNASSESSED_MESSAGE,ReportFixItem } from './report-shared';

export function formatIpSummary(basics: DomainBasicsSummary): string {
  const parts: string[] = [];
  if (basics.ipv4.length > 0) parts.push(`${basics.ipv4.length} IPv4`);
  if (basics.ipv6.length > 0) parts.push(`${basics.ipv6.length} IPv6`);
  return parts.length > 0 ? parts.join(' + ') : 'None';
}

export function formatIpDetails(basics: DomainBasicsSummary): string {
  const parts: string[] = [];
  if (basics.ipv4.length > 0) parts.push(`A: ${basics.ipv4.join(', ')}`);
  if (basics.ipv6.length > 0) parts.push(`AAAA: ${basics.ipv6.join(', ')}`);
  return parts.length > 0 ? parts.join(' • ') : 'No A/AAAA records';
}

export function formatNameserverBadge(nameservers: string[]): string {
  const nsCount = nameservers.length;
  const dnsNote = describeDnsProvider(nameservers);
  if (!dnsNote) {
    return `${nsCount} nameservers`;
  }
  const provider = dnsNote
    .replace('DNS appears to be managed by ', '')
    .replace('Nameservers are hosted at ', '');
  return `${nsCount} (${provider})`;
}

export function DomainBasicsPanel({ basics }: Readonly<{ basics: DomainBasicsSummary }>) {
  const [showDetails, setShowDetails] = useState(false);

  return (
    <div>
      <button
        type="button"
        aria-expanded={showDetails}
        onClick={() => setShowDetails((prev) => !prev)}
        className="grid w-full cursor-pointer grid-cols-1 gap-4 px-6 py-4 text-left transition-colors hover:bg-surface-subtle md:grid-cols-2"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Globe className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="text-body-sm font-semibold text-on-surface">Web address</span>
          </div>
          <span className="whitespace-nowrap rounded-full bg-surface-muted px-2.5 py-0.5 font-mono text-caption text-on-surface-subtle">
            {formatIpSummary(basics)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Server className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="text-body-sm font-semibold text-on-surface">Nameservers</span>
          </div>
          <span className="truncate whitespace-nowrap rounded-full bg-surface-muted px-2.5 py-0.5 font-mono text-caption text-on-surface-subtle">
            {formatNameserverBadge(basics.nameservers)}
          </span>
        </div>
      </button>

      <div
        className={
          showDetails
            ? 'grid grid-cols-1 gap-4 border-t border-outline-subtle bg-surface-subtle px-6 py-4 md:grid-cols-2'
            : 'hidden grid-cols-1 gap-4 border-t border-outline-subtle bg-surface-subtle px-6 py-4 md:grid-cols-2 print:grid'
        }
      >
        <div className="flex flex-col gap-1 rounded-lg border border-outline-subtle bg-surface p-3.5">
          <span className="text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
            A / AAAA Records
          </span>
          <code className="font-mono text-caption text-on-surface">{formatIpDetails(basics)}</code>
        </div>
        <div className="flex flex-col gap-1 rounded-lg border border-outline-subtle bg-surface p-3.5">
          <span className="text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
            Authoritative Nameservers
          </span>
          <code className="break-all font-mono text-caption text-on-surface">
            {basics.nameservers.length > 0 ? basics.nameservers.join(', ') : 'No nameservers'}
          </code>
        </div>
      </div>
    </div>
  );
}

export function buildContextLabel(
  optionalCount: number,
  showSpoof: boolean,
  scanNotesCount: number,
): string {
  const parts: string[] = [];
  if (optionalCount > 0) {
    parts.push(`Optional improvements (${optionalCount})`);
  }
  if (showSpoof) {
    parts.push('scammer preview');
  } else if (scanNotesCount > 0) {
    parts.push(`scan notes (${scanNotesCount})`);
  }
  return parts.join(' & ');
}

export function OptionalContextPanel({
  optionalExtraRecommendations,
  spoofExample,
  limitations,
  dkimUnassessed,
  showContextSection,
  scanNotesCount,
}: Readonly<{
  optionalExtraRecommendations: ReportFixItem[];
  spoofExample: ReturnType<typeof getSpoofRiskExample>;
  limitations: string[];
  dkimUnassessed: boolean;
  showContextSection: boolean;
  scanNotesCount: number;
}>) {
  const [open, setOpen] = useState(false);
  const showSpoof = showContextSection && Boolean(spoofExample);
  const showNotes = showContextSection && scanNotesCount > 0;
  const label = buildContextLabel(
    optionalExtraRecommendations.length,
    showSpoof,
    showContextSection ? scanNotesCount : 0,
  );

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full cursor-pointer items-center justify-between gap-4 px-6 py-3.5 text-left transition-colors hover:bg-surface-subtle"
      >
        <span className="text-body-sm font-semibold text-on-surface">{label}</span>
        <AccordionChevron open={open} />
      </button>

      <div
        className={
          open
            ? 'flex flex-col gap-4 border-t border-outline-subtle bg-surface-subtle px-6 pb-5 pt-3'
            : 'hidden flex-col gap-4 border-t border-outline-subtle bg-surface-subtle px-6 pb-5 pt-3 print:flex'
        }
      >
        {optionalExtraRecommendations.length > 0 && (
          <div className="flex flex-col gap-2">
            <span className="text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
              Optional Hardening Recommendations
            </span>
            <ul className="space-y-2 text-body-sm text-on-surface-subtle">
              {optionalExtraRecommendations.map((rec) => (
                <li
                  key={`${rec.affectedCheck}-${rec.title}`}
                  className="flex items-start justify-between gap-3 rounded-lg border border-outline-subtle bg-surface px-3.5 py-2.5"
                >
                  <span>
                    <strong className="font-mono text-caption text-primary">
                      {rec.affectedCheck}
                    </strong>{' '}
                    <strong className="text-on-surface">{rec.title}:</strong> {rec.suggestedAction}
                  </span>
                  <CopyTextButton text={rec.suggestedAction} label={`Copy ${rec.title}`} compact />
                </li>
              ))}
            </ul>
          </div>
        )}

        {spoofExample && showContextSection && (
          <div className="flex flex-col gap-2 rounded-lg bg-warn-container p-4">
            <div className="flex items-center gap-1.5 text-on-warn-container">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="text-caption font-semibold uppercase tracking-[0.3px]">
                What a scammer could send right now
              </span>
            </div>
            <p className="text-body-sm text-on-warn-container/90">{spoofExample.reason}</p>
            <p className="rounded bg-surface p-3 font-mono text-caption text-on-surface">
              From: {spoofExample.fromAddress} — Subject: {spoofExample.subject}
            </p>
          </div>
        )}

        {showNotes && (
          <div className="flex flex-col gap-1.5">
            <span className="text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
              Scan Notes / Limitations
            </span>
            <ul className="list-disc space-y-1 pl-5 text-caption text-on-surface-muted">
              {dkimUnassessed && limitations.length === 0 && (
                <li>
                  {DKIM_UNASSESSED_MESSAGE} {DKIM_UNASSESSED_DETAIL}
                </li>
              )}
              {limitations.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

export function DomainBasicsAndContextStrip({
  basics,
  optionalExtraRecommendations,
  spoofExample,
  limitations,
  dkimUnassessed,
  showContextSection,
}: Readonly<{
  basics?: DomainBasicsSummary;
  optionalExtraRecommendations: ReportFixItem[];
  spoofExample: ReturnType<typeof getSpoofRiskExample>;
  limitations: string[];
  dkimUnassessed: boolean;
  showContextSection: boolean;
}>) {
  const scanNotesCount = limitations.length + (dkimUnassessed && limitations.length === 0 ? 1 : 0);
  const hasContext =
    optionalExtraRecommendations.length > 0 ||
    (showContextSection && (Boolean(spoofExample) || scanNotesCount > 0));

  if (!basics && !hasContext) return null;

  return (
    <section
      aria-labelledby="appendix-heading"
      className="flex flex-col gap-3 print:break-inside-avoid"
    >
      <h2
        id="appendix-heading"
        className="text-[18px] font-semibold leading-[26px] text-on-surface"
      >
        Appendix: Domain Infrastructure &amp; Scan Context
      </h2>
      <div className="divide-y divide-outline-subtle overflow-hidden rounded-xl border border-outline-subtle bg-surface">
        {basics && <DomainBasicsPanel basics={basics} />}
        {hasContext && (
          <OptionalContextPanel
            optionalExtraRecommendations={optionalExtraRecommendations}
            spoofExample={spoofExample}
            limitations={limitations}
            dkimUnassessed={dkimUnassessed}
            showContextSection={showContextSection}
            scanNotesCount={scanNotesCount}
          />
        )}
      </div>
    </section>
  );
}


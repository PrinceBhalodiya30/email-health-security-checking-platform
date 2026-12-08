'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, FileUp, Info, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { DashboardShell } from '@/components/layout/dashboard-shell';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination, PaginatedResponse } from '@/components/ui/pagination';
import { useToast } from '@/components/ui/toast';
import {
  deleteDmarcReport,
  DmarcReportListItem,
  DmarcSendingSourceItem,
  DmarcSetupResponse,
  DmarcSourceClassification,
  fetchDmarcReports,
  fetchDmarcSetup,
  fetchDmarcSources,
  rotateDmarcSetup,
  updateDmarcSourceClassification,
} from '@/features/protection/api/protection.api';
import { apiRequest } from '@/lib/api/client';

interface ManagedDomain {
  id: string;
  name: string;
  isVerified: boolean;
}

interface DmarcSummary {
  domain: string;
  reportCount: number;
  totalMessages: number;
  alignedMessages: number;
  failedMessages: number;
  alignmentRatePercent: number | null;
  dispositions: { NONE: number; QUARANTINE: number; REJECT: number };
  sources: PaginatedResponse<{
    sourceIp: string;
    count: number;
    unalignedCount: number;
    requiresInvestigation: boolean;
  }>;
  limitation: string;
}

function getSetupStatusLabel(
  operationalStatus: DmarcSetupResponse['operationalStatus'],
  reportCount: number,
): string {
  if (operationalStatus !== 'OPERATIONAL') {
    return 'Inbound Not Configured';
  }
  return reportCount > 0 ? 'Receiving Reports' : 'Inbound Configured';
}

function getSourceBadgeStatus(
  classification: DmarcSendingSourceItem['classification'],
): string {
  if (classification === 'SUSPICIOUS_SOURCE') return 'FAIL';
  if (classification === 'KNOWN_LEGITIMATE') return 'PASS';
  return 'WARN';
}

function DmarcSetupCard({
  setup,
  reportCount,
  isRotating,
  isLoading,
  setupError,
  rotateError,
  onRotate,
  onRetrySetup,
}: Readonly<{
  setup: DmarcSetupResponse | undefined;
  reportCount: number;
  isRotating: boolean;
  isLoading: boolean;
  setupError: string | null;
  rotateError: string | null;
  onRotate: () => void;
  onRetrySetup: () => void;
}>) {
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [confirmRotateOpen, setConfirmRotateOpen] = useState(false);

  const copyField = async (field: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyError(null);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1500);
    } catch {
      setCopiedField(null);
      setCopyError('Unable to copy to clipboard. Copy the value manually.');
    }
  };

  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Info className="h-4 w-4 text-primary" aria-hidden="true" />
          <h2 className="text-[16px] font-semibold text-on-surface">
            DMARC Aggregate Reporting Setup
          </h2>
        </div>
        {setup && (
          <div className="flex items-center gap-2">
            <StatusBadge
              status={setup.operationalStatus === 'OPERATIONAL' ? 'PASS' : 'WARN'}
            />
            <span className="text-[12px] text-on-surface-subtle">
              {getSetupStatusLabel(setup.operationalStatus, reportCount)}
            </span>
          </div>
        )}
      </div>

      {isLoading && (
        <p className="text-[13px] text-on-surface-muted">
          Loading reporting setup...
        </p>
      )}
      {setupError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
        >
          <span>{setupError}</span>
          <Button size="sm" variant="secondary" onClick={onRetrySetup}>
            Retry setup
          </Button>
        </div>
      )}
      {setup && (
        <div className="space-y-2.5 text-[13px] text-on-surface-subtle">
          <p>{setup.statusNote}</p>
          {setup.ruaValue && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-subtle bg-surface-subtle px-3 py-2">
              <div className="min-w-0">
                <span className="text-[11px] font-semibold uppercase text-on-surface-muted">
                  Reporting Address (rua)
                </span>
                <p className="font-mono text-[12px] text-on-surface break-all">
                  {setup.ruaValue}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => copyField('rua', setup.ruaValue ?? '')}
                >
                  {copiedField === 'rua' ? (
                    <Check className="h-3.5 w-3.5 text-pass" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedField === 'rua' ? 'Copied' : 'Copy'}</span>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isRotating}
                  onClick={() => setConfirmRotateOpen(true)}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Rotate</span>
                </Button>
              </div>
            </div>
          )}
          {setup.suggestedDmarcRecord && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-subtle bg-surface-subtle px-3 py-2">
              <div className="min-w-0">
                <span className="text-[11px] font-semibold uppercase text-on-surface-muted">
                  Suggested _dmarc TXT Record
                </span>
                <p className="font-mono text-[12px] text-on-surface break-all">
                  {setup.suggestedDmarcRecord}
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  copyField('record', setup.suggestedDmarcRecord ?? '')
                }
              >
                {copiedField === 'record' ? (
                  <Check className="h-3.5 w-3.5 text-pass" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedField === 'record' ? 'Copied' : 'Copy'}</span>
              </Button>
            </div>
          )}
          {copyError && (
            <p role="alert" className="text-[12px] text-error">
              {copyError}
            </p>
          )}
          {rotateError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-error"
            >
              <span>{rotateError}</span>
              <Button
                size="sm"
                variant="secondary"
                disabled={isRotating}
                onClick={onRotate}
              >
                Retry rotation
              </Button>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmRotateOpen}
        title="Rotate DMARC reporting address?"
        description="Rotating generates a new inbound address. You will need to update your _dmarc DNS TXT record with the new address to keep receiving reports."
        confirmLabel="Rotate Address"
        variant="danger"
        isPending={isRotating}
        onCancel={() => setConfirmRotateOpen(false)}
        onConfirm={() => {
          setConfirmRotateOpen(false);
          onRotate();
        }}
      />
    </Card>
  );
}

const SOURCE_CLASSIFICATION_OPTIONS: {
  value: DmarcSourceClassification;
  label: string;
}[] = [
  { value: 'KNOWN_LEGITIMATE', label: 'Known Legitimate' },
  { value: 'NEW_SOURCE', label: 'New Source' },
  { value: 'AUTHENTICATION_FAILURE', label: 'Auth Failure' },
  { value: 'SUSPICIOUS_SOURCE', label: 'Suspicious' },
  { value: 'UNCLASSIFIED', label: 'Unclassified' },
];

function DmarcSourcesCard({
  sources,
  summarySources,
  sourcePage,
  limit,
  total,
  isLoading,
  isUpdatingClassification,
  error,
  onPageChange,
  onRetry,
  onUpdateClassification,
}: Readonly<{
  sources: DmarcSendingSourceItem[];
  summarySources: DmarcSummary['sources']['items'];
  sourcePage: number;
  limit: number;
  total: number;
  isLoading: boolean;
  isUpdatingClassification: boolean;
  error: string | null;
  onPageChange: (page: number) => void;
  onRetry: () => void;
  onUpdateClassification: (
    sourceId: string,
    classification: DmarcSourceClassification,
  ) => void;
}>) {
  let rows: React.ReactNode;
  if (error) {
    rows = (
      <tr>
        <td colSpan={6} className="px-5 py-5">
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 text-error"
          >
            <span>{error}</span>
            <Button size="sm" variant="secondary" onClick={onRetry}>
              Retry sources
            </Button>
          </div>
        </td>
      </tr>
    );
  } else if (isLoading && sources.length === 0 && summarySources.length === 0) {
    rows = (
      <tr>
        <td colSpan={5} className="px-5 py-8 text-center text-on-surface-muted">
          Loading sending sources...
        </td>
      </tr>
    );
  } else if (sources.length > 0) {
    rows = sources.map((src) => (
      <tr key={src.id}>
        <td className="px-5 py-3 font-mono font-semibold text-on-surface">
          {src.sourceIp}
        </td>
        <td className="px-5 py-3 font-mono">{src.totalMessages}</td>
        <td className="px-5 py-3 font-mono text-[12px] text-on-surface-subtle">
          SPF {src.spfPassCount} · DKIM {src.dkimPassCount} · Aligned{' '}
          {src.dmarcAlignedCount}
        </td>
        <td className="px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={getSourceBadgeStatus(src.classification)} />
            <select
              aria-label={`Classification for ${src.sourceIp}`}
              value={src.classification}
              disabled={isUpdatingClassification}
              onChange={(e) =>
                onUpdateClassification(
                  src.id,
                  e.target.value as DmarcSourceClassification,
                )
              }
              className="rounded border border-outline bg-surface px-2 py-1 text-[11px] font-medium text-on-surface"
            >
              {SOURCE_CLASSIFICATION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </td>
        <td className="px-5 py-3 text-[12px] text-on-surface-muted">
          {new Date(src.lastSeenAt).toLocaleDateString()}
        </td>
      </tr>
    ));
  } else if (summarySources.length > 0) {
    rows = summarySources.map((src) => (
      <tr key={src.sourceIp}>
        <td className="px-5 py-3 font-mono font-semibold text-on-surface">
          {src.sourceIp}
        </td>
        <td className="px-5 py-3 font-mono">{src.count}</td>
        <td className="px-5 py-3 font-mono text-[12px]">
          Unaligned: {src.unalignedCount}
        </td>
        <td className="px-5 py-3">
          <StatusBadge status={src.requiresInvestigation ? 'WARN' : 'PASS'} />
          <span className="ml-2 text-[12px] text-on-surface-subtle">
            {src.requiresInvestigation ? 'Needs Investigation' : 'Aligned'}
          </span>
        </td>
        <td className="px-5 py-3 text-[12px] text-on-surface-muted">—</td>
      </tr>
    ));
  } else {
    rows = (
      <tr>
        <td colSpan={5} className="px-5 py-8 text-center text-on-surface-muted">
          No DMARC report records ingested for this domain yet.
        </td>
      </tr>
    );
  }

  return (
    <Card className="p-0 overflow-hidden">
      <div className="border-b border-outline-subtle px-5 py-4">
        <h2 className="text-[16px] font-semibold text-on-surface">
          Classified Sending Sources
        </h2>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase text-on-surface-muted">
            <tr>
              <th className="px-5 py-3">Source IP</th>
              <th className="px-5 py-3">Messages</th>
              <th className="px-5 py-3">SPF / DKIM / Aligned</th>
              <th className="px-5 py-3">Classification</th>
              <th className="px-5 py-3">Observed</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-outline-subtle">{rows}</tbody>
        </table>
      </div>
      <Pagination
        page={sourcePage}
        limit={limit}
        total={error ? 0 : total}
        onPageChange={onPageChange}
        isLoading={isLoading}
      />
    </Card>
  );
}

function DmarcReportsTableCard({
  reports,
  reportsPage,
  limit,
  total,
  isLoading,
  isDeleting,
  error,
  onPageChange,
  onRetry,
  onDeleteReport,
}: Readonly<{
  reports: DmarcReportListItem[];
  reportsPage: number;
  limit: number;
  total: number;
  isLoading: boolean;
  isDeleting: boolean;
  error: string | null;
  onPageChange: (page: number) => void;
  onRetry: () => void;
  onDeleteReport: (reportId: string, orgName: string) => void;
}>) {
  let rows: React.ReactNode;
  if (error) {
    rows = (
      <tr>
        <td colSpan={6} className="px-5 py-5">
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 text-error"
          >
            <span>{error}</span>
            <Button size="sm" variant="secondary" onClick={onRetry}>
              Retry reports
            </Button>
          </div>
        </td>
      </tr>
    );
  } else if (isLoading && reports.length === 0) {
    rows = (
      <tr>
        <td colSpan={6} className="px-5 py-8 text-center text-on-surface-muted">
          Loading DMARC reports...
        </td>
      </tr>
    );
  } else if (reports.length === 0) {
    rows = (
      <tr>
        <td colSpan={6} className="px-5 py-8 text-center text-on-surface-muted">
          No DMARC reports persisted yet.
        </td>
      </tr>
    );
  } else {
    rows = reports.map((rep) => (
      <tr key={rep.id}>
        <td className="px-5 py-3 font-semibold text-on-surface">
          {rep.orgName}
        </td>
        <td className="px-5 py-3 font-mono text-[12px] text-on-surface-subtle">
          {rep.reportId}
        </td>
        <td className="px-5 py-3 text-[12px] text-on-surface-muted">
          {new Date(rep.dateBegin).toLocaleDateString()} –{' '}
          {new Date(rep.dateEnd).toLocaleDateString()}
        </td>
        <td className="px-5 py-3 font-mono text-[12px]">
          {rep.recordCount} ({rep.alignedCount} aligned / {rep.failedCount}{' '}
          failed)
        </td>
        <td className="px-5 py-3 font-mono text-[12px]">
          p={rep.policy?.p ?? '—'}
        </td>
        <td className="px-5 py-3 text-right">
          <Button
            size="sm"
            variant="secondary"
            disabled={isDeleting}
            aria-label={`Delete report ${rep.reportId}`}
            onClick={() => onDeleteReport(rep.id, rep.orgName)}
            className="text-error hover:bg-error-container hover:text-on-error-container"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Delete</span>
          </Button>
        </td>
      </tr>
    ));
  }

  return (
    <Card className="p-0 overflow-hidden">
      <div className="border-b border-outline-subtle px-5 py-4">
        <h2 className="text-[16px] font-semibold text-on-surface">
          Ingested DMARC Aggregate Reports
        </h2>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase text-on-surface-muted">
            <tr>
              <th className="px-5 py-3">Reporting Org</th>
              <th className="px-5 py-3">Report ID</th>
              <th className="px-5 py-3">Date Range</th>
              <th className="px-5 py-3">Messages</th>
              <th className="px-5 py-3">Policy</th>
              <th className="px-5 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-outline-subtle">{rows}</tbody>
        </table>
      </div>
      <Pagination
        page={reportsPage}
        limit={limit}
        total={error ? 0 : total}
        onPageChange={onPageChange}
        isLoading={isLoading}
      />
    </Card>
  );
}

function formatQueryError(err: unknown, fallback: string): string | null {
  if (!err) return null;
  return err instanceof Error ? err.message : fallback;
}

function DmarcUploadCard({
  isPending,
  uploadErr,
  uploadMsg,
  onSelectFile,
}: Readonly<{
  isPending: boolean;
  uploadErr: string | null;
  uploadMsg: string | null;
  onSelectFile: (file: File) => void;
}>) {
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <FileUp className="h-5 w-5 text-primary" aria-hidden="true" />
          <div>
            <h2 className="text-[16px] font-semibold text-on-surface">
              Upload DMARC Aggregate Report (.xml / .xml.gz / .zip)
            </h2>
            <p className="text-[12px] text-on-surface-muted">
              DTDs, external entities, and decompression bombs are blocked
              automatically.
            </p>
          </div>
        </div>
        <label className="cursor-pointer">
          <input
            type="file"
            accept=".xml,.gz,.xml.gz,.zip"
            className="hidden"
            disabled={isPending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                onSelectFile(file);
              }
              e.target.value = '';
            }}
          />
          <span className="inline-flex items-center rounded-lg bg-primary px-4 py-2 text-[13px] font-semibold text-on-primary hover:bg-primary/90">
            {isPending ? 'Uploading...' : 'Choose Report File'}
          </span>
        </label>
      </div>

      {uploadErr && (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
        >
          {uploadErr}
        </div>
      )}
      {uploadMsg && (
        <output className="mt-3 block rounded-lg border border-pass/30 bg-pass-container p-3 text-[13px] text-on-pass-container">
          {uploadMsg}
        </output>
      )}
    </Card>
  );
}

function DmarcReportsContent({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [selectedDomainId, setSelectedDomainId] = useState<string>('');
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const [sourcePage, setSourcePage] = useState(1);
  const [reportsPage, setReportsPage] = useState(1);
  const [pendingDeleteReport, setPendingDeleteReport] = useState<{
    id: string;
    orgName: string;
  } | null>(null);

  const domainsQuery = useQuery({
    queryKey: ['domains', userId],
    queryFn: () =>
      apiRequest<PaginatedResponse<ManagedDomain>>('/domains?page=1&limit=100'),
  });

  const verifiedDomains = (domainsQuery.data?.items ?? []).filter(
    (d) => d.isVerified,
  );
  const hasSelectedInUser = verifiedDomains.some(
    (d) => d.id === selectedDomainId,
  );
  const effectiveDomainId = hasSelectedInUser
    ? selectedDomainId
    : (verifiedDomains[0]?.id ?? '');

  const setupQuery = useQuery({
    queryKey: ['dmarc-setup', userId, effectiveDomainId],
    enabled: Boolean(effectiveDomainId),
    queryFn: () => fetchDmarcSetup(effectiveDomainId),
  });

  const summaryQuery = useQuery({
    queryKey: ['dmarc-summary', userId, effectiveDomainId, sourcePage],
    enabled: Boolean(effectiveDomainId),
    queryFn: () =>
      apiRequest<DmarcSummary>(
        `/domains/${effectiveDomainId}/dmarc/summary?page=${sourcePage}&limit=20`,
      ),
  });

  const sourcesQuery = useQuery({
    queryKey: ['dmarc-sources', userId, effectiveDomainId, sourcePage],
    enabled: Boolean(effectiveDomainId),
    queryFn: () => fetchDmarcSources(effectiveDomainId, sourcePage, 20),
  });

  const reportsQuery = useQuery({
    queryKey: ['dmarc-reports', userId, effectiveDomainId, reportsPage],
    enabled: Boolean(effectiveDomainId),
    queryFn: () => fetchDmarcReports(effectiveDomainId, reportsPage, 10),
  });

  const rotateMutation = useMutation({
    mutationFn: () => rotateDmarcSetup(effectiveDomainId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['dmarc-setup', userId, effectiveDomainId],
      });
    },
  });

  const ingestMutation = useMutation({
    mutationFn: async (file: File) => {
      const maxBytes = 5 * 1024 * 1024;
      if (file.size > maxBytes) {
        throw new Error('DMARC report file exceeds the 5 MB upload limit.');
      }

      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const chunkSize = 0x8000;
      const chunks: string[] = [];
      for (let i = 0; i < bytes.length; i += chunkSize) {
        chunks.push(String.fromCodePoint(...bytes.subarray(i, i + chunkSize)));
      }
      const contentBase64 = btoa(chunks.join(''));
      const isGzip = file.name.toLowerCase().endsWith('.gz');

      return apiRequest<{ reportId: string; recordCount: number }>(
        `/domains/${effectiveDomainId}/dmarc/ingest`,
        {
          method: 'POST',
          body: { contentBase64, isGzip, filename: file.name },
        },
      );
    },
    onSuccess: (res) => {
      setUploadErr(null);
      setUploadMsg(
        `Ingested report ${res.reportId} (${res.recordCount} messages).`,
      );
      void queryClient.invalidateQueries({
        queryKey: ['dmarc-summary', userId, effectiveDomainId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['dmarc-sources', userId, effectiveDomainId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['dmarc-reports', userId, effectiveDomainId],
      });
    },
    onError: (err: unknown) => {
      setUploadMsg(null);
      setUploadErr(
        err instanceof Error ? err.message : 'Failed to ingest DMARC report.',
      );
    },
  });

  const deleteReportMutation = useMutation({
    mutationFn: (reportId: string) =>
      deleteDmarcReport(effectiveDomainId, reportId),
    onSuccess: () => {
      setPendingDeleteReport(null);
      showToast('DMARC report deleted.', 'success');
      void queryClient.invalidateQueries({
        queryKey: ['dmarc-summary', userId, effectiveDomainId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['dmarc-reports', userId, effectiveDomainId],
      });
    },
    onError: (err: unknown) => {
      setPendingDeleteReport(null);
      showToast(
        err instanceof Error ? err.message : 'Unable to delete DMARC report.',
        'error',
      );
    },
  });

  const reclassifySourceMutation = useMutation({
    mutationFn: ({
      sourceId,
      classification,
    }: {
      sourceId: string;
      classification: DmarcSourceClassification;
    }) =>
      updateDmarcSourceClassification(
        effectiveDomainId,
        sourceId,
        classification,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['dmarc-sources', userId, effectiveDomainId],
      });
    },
    onError: (err: unknown) => {
      showToast(
        err instanceof Error
          ? err.message
          : 'Unable to update source classification.',
        'error',
      );
    },
  });

  const handleDeleteReport = (reportId: string, orgName: string) => {
    setPendingDeleteReport({ id: reportId, orgName });
  };

  const summary = summaryQuery.data;

  let summarySection: React.ReactNode = null;
  if (summaryQuery.isLoading) {
    summarySection = (
      <Card>
        <p className="text-[13px] text-on-surface-muted">
          Loading DMARC summary...
        </p>
      </Card>
    );
  } else if (summaryQuery.error) {
    summarySection = (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
      >
        {summaryQuery.error instanceof Error
          ? summaryQuery.error.message
          : 'Unable to load DMARC summary.'}
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void summaryQuery.refetch()}
        >
          Retry summary
        </Button>
      </div>
    );
  } else if (summary) {
    summarySection = (
      <>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
              Reports Ingested
            </p>
            <p className="mt-2 text-[28px] font-bold text-on-surface">
              {summary.reportCount}
            </p>
          </Card>
          <Card>
            <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
              Total Messages
            </p>
            <p className="mt-2 text-[28px] font-bold text-on-surface">
              {summary.totalMessages}
            </p>
          </Card>
          <Card>
            <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
              Alignment Rate
            </p>
            <p className="mt-2 text-[28px] font-bold text-on-surface">
              {summary.alignmentRatePercent !== null
                ? `${summary.alignmentRatePercent}%`
                : '—'}
            </p>
          </Card>
          <Card>
            <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
              Dispositions
            </p>
            <p className="mt-2 font-mono text-[13px] text-on-surface">
              None: {summary.dispositions.NONE} · Quar:{' '}
              {summary.dispositions.QUARANTINE} · Rej:{' '}
              {summary.dispositions.REJECT}
            </p>
          </Card>
        </div>

        <DmarcSourcesCard
          sources={sourcesQuery.data?.items ?? []}
          summarySources={summary.sources.items}
          sourcePage={sourcePage}
          limit={sourcesQuery.data?.limit ?? summary.sources.limit}
          total={sourcesQuery.data?.total ?? summary.sources.total}
          isLoading={sourcesQuery.isLoading}
          isUpdatingClassification={reclassifySourceMutation.isPending}
          error={formatQueryError(
            sourcesQuery.error,
            'Unable to load sending sources.',
          )}
          onPageChange={setSourcePage}
          onRetry={() => void sourcesQuery.refetch()}
          onUpdateClassification={(sourceId, classification) =>
            reclassifySourceMutation.mutate({ sourceId, classification })
          }
        />

        <DmarcReportsTableCard
          reports={reportsQuery.data?.items ?? []}
          reportsPage={reportsPage}
          limit={reportsQuery.data?.limit ?? 10}
          total={reportsQuery.data?.total ?? 0}
          isLoading={reportsQuery.isLoading}
          isDeleting={deleteReportMutation.isPending}
          error={formatQueryError(
            reportsQuery.error,
            'Unable to load DMARC reports.',
          )}
          onPageChange={setReportsPage}
          onRetry={() => void reportsQuery.refetch()}
          onDeleteReport={handleDeleteReport}
        />

        <div className="flex items-start gap-2.5 rounded-xl border border-outline-subtle bg-surface p-4 text-[12px] text-on-surface-muted">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{summary.limitation}</span>
        </div>
      </>
    );
  }

  let domainContent: React.ReactNode;
  if (domainsQuery.isLoading) {
    domainContent = (
      <Card>
        <p className="text-[14px] text-on-surface-muted">
          Loading verified domains...
        </p>
      </Card>
    );
  } else if (domainsQuery.error) {
    domainContent = (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
      >
        <span>
          {domainsQuery.error instanceof Error
            ? domainsQuery.error.message
            : 'Unable to load domains.'}
        </span>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void domainsQuery.refetch()}
        >
          Retry domains
        </Button>
      </div>
    );
  } else if (verifiedDomains.length === 0) {
    domainContent = (
      <Card>
        <p className="text-[14px] text-on-surface-subtle">
          No DNS-verified domains yet. Verify a domain under{' '}
          <strong>Managed Domains</strong> before ingesting DMARC aggregate
          reports.
        </p>
      </Card>
    );
  } else {
    domainContent = (
      <>
        <DmarcSetupCard
          setup={setupQuery.data}
          reportCount={summary?.reportCount ?? 0}
          isRotating={rotateMutation.isPending}
          isLoading={setupQuery.isLoading}
          setupError={formatQueryError(
            setupQuery.error,
            'Unable to load reporting setup.',
          )}
          rotateError={formatQueryError(
            rotateMutation.error,
            'Unable to rotate reporting address.',
          )}
          onRotate={() => rotateMutation.mutate()}
          onRetrySetup={() => void setupQuery.refetch()}
        />

        <DmarcUploadCard
          isPending={ingestMutation.isPending}
          uploadErr={uploadErr}
          uploadMsg={uploadMsg}
          onSelectFile={(file) => ingestMutation.mutate(file)}
        />

        {summarySection}
      </>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-bold text-on-surface">
            DMARC Aggregate Reports
          </h1>
          <p className="mt-1 text-[14px] text-on-surface-subtle">
            Upload <code className="font-mono text-[13px]">.xml</code> or{' '}
            <code className="font-mono text-[13px]">.xml.gz</code> DMARC
            aggregate reports for verified domains to monitor sender alignment.
          </p>
        </div>

        {verifiedDomains.length > 0 && (
          <select
            aria-label="Select verified domain"
            value={effectiveDomainId}
            onChange={(e) => {
              setSelectedDomainId(e.target.value);
              setSourcePage(1);
              setReportsPage(1);
              setUploadMsg(null);
              setUploadErr(null);
            }}
            className="rounded-lg border border-outline bg-surface px-3 py-2 font-mono text-[13px] font-semibold text-on-surface"
          >
            {verifiedDomains.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {domainContent}

      <ConfirmDialog
        open={Boolean(pendingDeleteReport)}
        title="Delete DMARC report?"
        description={
          pendingDeleteReport
            ? `Delete this DMARC aggregate report from ${pendingDeleteReport.orgName}? Its stored records will be permanently removed.`
            : ''
        }
        confirmLabel="Delete Report"
        variant="danger"
        isPending={deleteReportMutation.isPending}
        onCancel={() => setPendingDeleteReport(null)}
        onConfirm={() => {
          if (pendingDeleteReport) {
            deleteReportMutation.mutate(pendingDeleteReport.id);
          }
        }}
      />
    </div>
  );
}

export default function DmarcReportsPage() {
  return (
    <DashboardShell>
      {({ user }) => <DmarcReportsContent key={user.id} userId={user.id} />}
    </DashboardShell>
  );
}

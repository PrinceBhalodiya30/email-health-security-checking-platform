'use client';

import { useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { AdminShell } from '@/components/layout/admin-shell';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { apiRequest } from '@/lib/api/client';

interface AdminOrgItem {
  id: string;
  name: string;
  createdAt: string;
  memberCount: number;
  pendingInviteCount?: number;
  domainCount: number;
  scanCount: number;
}

interface AdminOrgDetail {
  id: string;
  name: string;
  createdAt: string;
  members: Array<{
    id: string;
    userId: string;
    email: string;
    name: string | null;
    role: string;
    joinedAt: string;
  }>;
  pendingInvites: Array<{
    id: string;
    email: string;
    role: string;
    expiresAt: string;
  }>;
  domains: Array<{
    id: string;
    name: string;
    verifiedAt: string | null;
    currentScore: number | null;
    currentGrade: string | null;
  }>;
}

interface AdminScanItem {
  scanId: string;
  domain: string;
  status: string;
  scoreTotal: number | null;
  grade: string | null;
  rulesVersion?: string | null;
  isAnonymous: boolean;
  organisationName: string | null;
  failureReason: string | null;
  createdAt: string;
}

interface AdminScanDetail {
  scanId: string;
  domain: string;
  status: string;
  scoreTotal: number | null;
  scoreDelivery: number | null;
  scoreSecurity: number | null;
  grade: string | null;
  rulesVersion: string | null;
  failureReason: string | null;
  organisationName: string | null;
  createdAt: string;
  completedAt: string | null;
  checks: Array<{
    checkType: string;
    category: string;
    status: string;
    score: number | null;
    maxScore: number | null;
    summary: string | null;
    details?: Record<string, unknown> | null;
  }>;
}

function getAdminDomainSummary(domain: AdminOrgDetail['domains'][number]): string {
  if (domain.currentScore !== null) {
    return `${domain.currentScore}/100 (${domain.currentGrade ?? '—'})`;
  }
  return domain.verifiedAt ? 'Verified' : 'Unverified';
}

function OrganisationMembersList({
  members,
  page,
  pageSize,
  onPageChange,
}: Readonly<{
  members: AdminOrgDetail['members'];
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
}>) {
  return (
    <div>
      <h3 className="text-[12px] font-semibold uppercase tracking-wide text-on-surface-muted">
        Members ({members.length})
      </h3>
      <ul className="mt-2 space-y-1.5 text-[12px]">
        {members
          .slice((page - 1) * pageSize, page * pageSize)
          .map((member) => (
            <li
              key={member.id}
              className="flex items-center justify-between gap-2 rounded bg-surface-subtle px-2.5 py-1.5"
            >
              <span className="truncate font-mono text-on-surface">
                {member.email}
              </span>
              <span className="shrink-0 font-semibold text-on-surface-muted">
                {member.role}
              </span>
            </li>
          ))}
      </ul>
      <Pagination
        page={page}
        limit={pageSize}
        total={members.length}
        onPageChange={onPageChange}
        className="mt-2 px-0"
      />
    </div>
  );
}

function PendingInvitationsList({
  invitations,
  page,
  pageSize,
  onPageChange,
}: Readonly<{
  invitations: AdminOrgDetail['pendingInvites'];
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
}>) {
  let content: React.ReactNode;
  if (invitations.length === 0) {
    content = <p className="mt-2 text-[12px] text-on-surface-muted">None</p>;
  } else {
    content = (
      <ul className="mt-2 space-y-1.5 text-[12px]">
        {invitations
          .slice((page - 1) * pageSize, page * pageSize)
          .map((invitation) => (
            <li
              key={invitation.id}
              className="flex items-center justify-between gap-2 rounded bg-surface-subtle px-2.5 py-1.5"
            >
              <span className="truncate font-mono text-on-surface">
                {invitation.email}
              </span>
              <span className="shrink-0 text-on-surface-muted">
                {invitation.role}
              </span>
            </li>
          ))}
      </ul>
    );
  }

  return (
    <div>
      <h3 className="text-[12px] font-semibold uppercase tracking-wide text-on-surface-muted">
        Pending Invites ({invitations.length})
      </h3>
      {content}
      <Pagination
        page={page}
        limit={pageSize}
        total={invitations.length}
        onPageChange={onPageChange}
        className="mt-2 px-0"
      />
    </div>
  );
}

function OrganisationDomainsList({
  domains,
  page,
  pageSize,
  onPageChange,
}: Readonly<{
  domains: AdminOrgDetail['domains'];
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
}>) {
  let content: React.ReactNode;
  if (domains.length === 0) {
    content = <p className="mt-2 text-[12px] text-on-surface-muted">None</p>;
  } else {
    content = (
      <ul className="mt-2 space-y-1.5 text-[12px]">
        {domains
          .slice((page - 1) * pageSize, page * pageSize)
          .map((domain) => (
            <li
              key={domain.id}
              className="flex items-center justify-between gap-2 rounded bg-surface-subtle px-2.5 py-1.5"
            >
              <span className="truncate font-mono text-on-surface">
                {domain.name}
              </span>
              <span className="shrink-0 text-on-surface-muted">
                {getAdminDomainSummary(domain)}
              </span>
            </li>
          ))}
      </ul>
    );
  }

  return (
    <div>
      <h3 className="text-[12px] font-semibold uppercase tracking-wide text-on-surface-muted">
        Domains ({domains.length})
      </h3>
      {content}
      <Pagination
        page={page}
        limit={pageSize}
        total={domains.length}
        onPageChange={onPageChange}
        className="mt-2 px-0"
      />
    </div>
  );
}

function OrganisationDetailPanel({
  detail,
  isLoading,
  error,
  memberPage,
  invitePage,
  domainPage,
  pageSize,
  onClose,
  onMemberPageChange,
  onInvitePageChange,
  onDomainPageChange,
}: Readonly<{
  detail: AdminOrgDetail | undefined;
  isLoading: boolean;
  error: unknown;
  memberPage: number;
  invitePage: number;
  domainPage: number;
  pageSize: number;
  onClose: () => void;
  onMemberPageChange: (page: number) => void;
  onInvitePageChange: (page: number) => void;
  onDomainPageChange: (page: number) => void;
}>) {
  let content: React.ReactNode = null;
  if (isLoading) {
    content = (
      <p className="text-[13px] text-on-surface-muted">
        Loading organisation details...
      </p>
    );
  } else if (error) {
    content = (
      <p className="text-[13px] text-error">
        {error instanceof Error
          ? error.message
          : 'Unable to load organisation details.'}
      </p>
    );
  } else if (detail) {
    content = (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <OrganisationMembersList
          members={detail.members}
          page={memberPage}
          pageSize={pageSize}
          onPageChange={onMemberPageChange}
        />
        <PendingInvitationsList
          invitations={detail.pendingInvites}
          page={invitePage}
          pageSize={pageSize}
          onPageChange={onInvitePageChange}
        />
        <OrganisationDomainsList
          domains={detail.domains}
          page={domainPage}
          pageSize={pageSize}
          onPageChange={onDomainPageChange}
        />
      </div>
    );
  }

  return (
    <Card className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[16px] font-semibold text-on-surface">
          {detail?.name ?? 'Organisation Details'}
        </h2>
        <button
          type="button"
          aria-label="Close organisation details"
          onClick={onClose}
          className="rounded-lg p-1 text-on-surface-muted hover:bg-surface-muted hover:text-on-surface"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {content}
    </Card>
  );
}

function OrganisationRows({
  orgs,
  isLoading,
  error,
  onSelect,
}: Readonly<{
  orgs: AdminOrgItem[];
  isLoading: boolean;
  error: unknown;
  onSelect: (id: string) => void;
}>) {
  if (isLoading) {
    return (
      <tr>
        <td colSpan={6} className="px-6 py-10 text-center text-on-surface-muted">
          Loading organisations...
        </td>
      </tr>
    );
  }
  if (error) {
    return (
      <tr>
        <td colSpan={6} className="px-6 py-10 text-center text-error">
          {error instanceof Error
            ? error.message
            : 'Unable to load organisations.'}
        </td>
      </tr>
    );
  }
  if (orgs.length === 0) {
    return (
      <tr>
        <td colSpan={6} className="px-6 py-10 text-center text-on-surface-muted">
          No organisations found.
        </td>
      </tr>
    );
  }

  return orgs.map((org) => (
    <tr key={org.id} className="hover:bg-surface-subtle">
      <td className="whitespace-nowrap px-6 py-4 font-semibold text-on-surface">
        {org.name}
      </td>
      <td className="whitespace-nowrap px-4 py-4 text-right font-mono text-[12px] tabular-nums text-on-surface">
        {org.memberCount}
        {(org.pendingInviteCount ?? 0) > 0 && (
          <span className="ml-1.5 text-[11px] text-on-surface-muted">
            (+{org.pendingInviteCount} pending)
          </span>
        )}
      </td>
      <td className="whitespace-nowrap px-4 py-4 text-right font-mono text-[12px] tabular-nums text-on-surface">
        {org.domainCount}
      </td>
      <td className="whitespace-nowrap px-4 py-4 text-right font-mono text-[12px] tabular-nums text-on-surface">
        {org.scanCount}
      </td>
      <td className="whitespace-nowrap px-4 py-4 text-right tabular-nums text-on-surface-muted">
        {new Date(org.createdAt).toLocaleDateString()}
      </td>
      <td className="whitespace-nowrap px-6 py-4 text-right">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => onSelect(org.id)}
        >
          Inspect
        </Button>
      </td>
    </tr>
  ));
}

function PlatformScanRows({
  scans,
  isLoading,
  error,
  onInspect,
}: Readonly<{
  scans: AdminScanItem[];
  isLoading: boolean;
  error: unknown;
  onInspect: (scanId: string) => void;
}>) {
  if (isLoading) {
    return (
      <tr>
        <td colSpan={6} className="px-6 py-10 text-center text-on-surface-muted">
          Loading platform scans...
        </td>
      </tr>
    );
  }
  if (error) {
    return (
      <tr>
        <td colSpan={6} className="px-6 py-10 text-center text-error">
          {error instanceof Error
            ? error.message
            : 'Unable to load platform scans.'}
        </td>
      </tr>
    );
  }
  if (scans.length === 0) {
    return (
      <tr>
        <td colSpan={6} className="px-6 py-10 text-center text-on-surface-muted">
          No scans matched your filters.
        </td>
      </tr>
    );
  }

  return scans.map((scan) => (
    <tr key={scan.scanId} className="hover:bg-surface-subtle">
      <td className="px-6 py-4">
        <p className="font-mono font-semibold text-on-surface">{scan.domain}</p>
        {scan.failureReason && (
          <p className="mt-0.5 max-w-md truncate text-[11px] text-error">
            {scan.failureReason}
          </p>
        )}
      </td>
      <td className="whitespace-nowrap px-4 py-4">
        <StatusBadge status={scan.status} />
      </td>
      <td className="whitespace-nowrap px-4 py-4 font-mono text-[12px] tabular-nums text-on-surface">
        {scan.scoreTotal !== null
          ? `${scan.scoreTotal}/100 (${scan.grade ?? '—'})`
          : '—'}
      </td>
      <td className="whitespace-nowrap px-4 py-4 text-on-surface-subtle">
        {scan.organisationName ?? 'Anonymous'}
      </td>
      <td className="whitespace-nowrap px-4 py-4 text-right tabular-nums text-on-surface-muted">
        {new Date(scan.createdAt).toLocaleString()}
      </td>
      <td className="whitespace-nowrap px-6 py-4 text-right">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => onInspect(scan.scanId)}
        >
          Inspect
        </Button>
      </td>
    </tr>
  ));
}

function OrganisationsAndScansContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeTab = searchParams.get('tab') === 'scans' ? 'scans' : 'orgs';

  const [orgSearch, setOrgSearch] = useState('');
  const [orgPage, setOrgPage] = useState(1);
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);

  const [scanSearch, setScanSearch] = useState('');
  const [scanStatus, setScanStatus] = useState('ALL');
  const [scanScope, setScanScope] = useState('ALL');
  const [scanPage, setScanPage] = useState(1);
  const [selectedScanId, setSelectedScanId] = useState<string | null>(null);
  const [expandedScanCheck, setExpandedScanCheck] = useState<string | null>(
    null,
  );

  const SUB_LIST_PAGE_SIZE = 5;
  const [memberPage, setMemberPage] = useState(1);
  const [invitePage, setInvitePage] = useState(1);
  const [domainPage, setDomainPage] = useState(1);

  // Reset the detail sub-list pages whenever a different organisation is
  // selected (or the panel is closed).
  useEffect(() => {
    setMemberPage(1);
    setInvitePage(1);
    setDomainPage(1);
  }, [selectedOrgId]);

  const orgsQuery = useQuery({
    queryKey: ['admin-orgs', orgSearch, orgPage],
    queryFn: () => {
      const params = new URLSearchParams({
        limit: '20',
        page: String(orgPage),
      });
      if (orgSearch.trim()) params.set('search', orgSearch.trim());
      return apiRequest<{ items: AdminOrgItem[]; total: number }>(
        `/admin/organisations?${params.toString()}`,
      );
    },
  });

  const orgDetailQuery = useQuery({
    queryKey: ['admin-org-detail', selectedOrgId],
    queryFn: () =>
      apiRequest<AdminOrgDetail>(`/admin/organisations/${selectedOrgId}`),
    enabled: Boolean(selectedOrgId),
  });

  const scansQuery = useQuery({
    queryKey: ['admin-scans', scanSearch, scanStatus, scanScope, scanPage],
    queryFn: () => {
      const params = new URLSearchParams({
        limit: '20',
        page: String(scanPage),
      });
      if (scanSearch.trim()) params.set('search', scanSearch.trim());
      if (scanStatus !== 'ALL') params.set('status', scanStatus);
      if (scanScope !== 'ALL') params.set('scope', scanScope);
      return apiRequest<{ items: AdminScanItem[]; total: number }>(
        `/admin/scans?${params.toString()}`,
      );
    },
  });

  const scanDetailQuery = useQuery({
    queryKey: ['admin-scan-detail', selectedScanId],
    queryFn: () =>
      apiRequest<AdminScanDetail>(`/admin/scans/${selectedScanId}`),
    enabled: Boolean(selectedScanId),
  });

  const orgs = orgsQuery.data?.items ?? [];
  const totalOrgs = orgsQuery.data?.total ?? 0;
  const scans = scansQuery.data?.items ?? [];
  const totalScans = scansQuery.data?.total ?? 0;

  return (
    <>
      {/* Tabbed View Switcher */}
      <div
        role="tablist"
        aria-label="Organisations and Global Scans"
        className="flex flex-wrap items-center justify-between gap-4 border-b border-outline-subtle"
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'orgs'}
            onClick={() => router.push('/admin/organisations')}
            className={`cursor-pointer border-b-2 px-4 py-2.5 text-[13px] font-semibold transition-colors ${
              activeTab === 'orgs'
                ? 'border-primary text-primary'
                : 'border-transparent text-on-surface-muted hover:text-on-surface'
            }`}
          >
            Organisations ({totalOrgs})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'scans'}
            onClick={() => router.push('/admin/organisations?tab=scans')}
            className={`cursor-pointer border-b-2 px-4 py-2.5 text-[13px] font-semibold transition-colors ${
              activeTab === 'scans'
                ? 'border-primary text-primary'
                : 'border-transparent text-on-surface-muted hover:text-on-surface'
            }`}
          >
            Recent Platform Scans ({totalScans})
          </button>
        </div>

        {activeTab === 'orgs' ? (
          <div className="relative mb-2 flex items-center">
            <Search
              className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-on-surface-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label="Search organisations"
              value={orgSearch}
              onChange={(e) => {
                setOrgSearch(e.target.value);
                setOrgPage(1);
              }}
              placeholder="Search organisations..."
              className="rounded-lg border border-outline bg-surface py-1.5 pl-8 pr-3 text-[13px] text-on-surface focus:border-primary focus:outline-none"
            />
          </div>
        ) : (
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <div className="relative flex items-center">
              <Search
                className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-on-surface-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="Search scans by domain"
                value={scanSearch}
                onChange={(e) => {
                  setScanSearch(e.target.value);
                  setScanPage(1);
                }}
                placeholder="Search domain..."
                className="rounded-lg border border-outline bg-surface py-1.5 pl-8 pr-3 text-[13px] text-on-surface focus:border-primary focus:outline-none"
              />
            </div>
            <select
              aria-label="Filter scans by status"
              value={scanStatus}
              onChange={(e) => {
                setScanStatus(e.target.value);
                setScanPage(1);
              }}
              className="rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-[13px] text-on-surface"
            >
              <option value="ALL">All Statuses</option>
              <option value="COMPLETE">COMPLETE</option>
              <option value="PARTIAL">PARTIAL</option>
              <option value="FAILED">FAILED</option>
              <option value="RUNNING">RUNNING</option>
              <option value="QUEUED">QUEUED</option>
            </select>
            <select
              aria-label="Filter scans by scope"
              value={scanScope}
              onChange={(e) => {
                setScanScope(e.target.value);
                setScanPage(1);
              }}
              className="rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-[13px] text-on-surface"
            >
              <option value="ALL">All Scopes</option>
              <option value="organisation">Organisation</option>
              <option value="anonymous">Anonymous</option>
            </select>
          </div>
        )}
      </div>

      {/* Tab 1: Organisations Table */}
      {activeTab === 'orgs' && (
        <>
          {orgsQuery.error && (
            <div
              role="alert"
              className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] font-medium text-on-error-container"
            >
              {orgsQuery.error instanceof Error
                ? orgsQuery.error.message
                : 'Unable to load organisations.'}
            </div>
          )}

          {selectedOrgId && (
            <OrganisationDetailPanel
              detail={orgDetailQuery.data}
              isLoading={orgDetailQuery.isLoading}
              error={orgDetailQuery.error}
              memberPage={memberPage}
              invitePage={invitePage}
              domainPage={domainPage}
              pageSize={SUB_LIST_PAGE_SIZE}
              onClose={() => setSelectedOrgId(null)}
              onMemberPageChange={setMemberPage}
              onInvitePageChange={setInvitePage}
              onDomainPageChange={setDomainPage}
            />
          )}

          <Card className="overflow-hidden p-0">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
                    <th scope="col" className="px-6 py-3">
                      Organisation Name
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Members
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Domains
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Scans
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Created Date
                    </th>
                    <th scope="col" className="px-6 py-3 text-right">
                      Details
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-subtle text-[13px]">
                  <OrganisationRows
                    orgs={orgs}
                    isLoading={orgsQuery.isLoading}
                    error={orgsQuery.error}
                    onSelect={setSelectedOrgId}
                  />
                </tbody>
              </table>
            </div>

            <Pagination
              page={orgPage}
              limit={20}
              total={totalOrgs}
              onPageChange={setOrgPage}
              isLoading={orgsQuery.isFetching}
            />
          </Card>
        </>
      )}

      {/* Tab 2: Global Scans Table */}
      {activeTab === 'scans' && (
        <>
          {scansQuery.error && (
            <div
              role="alert"
              className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] font-medium text-on-error-container"
            >
              {scansQuery.error instanceof Error
                ? scansQuery.error.message
                : 'Unable to load platform scans.'}
            </div>
          )}

          {selectedScanId && (
            <Card className="space-y-4 border-primary/30 p-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="font-mono text-[16px] font-semibold text-on-surface">
                    {scanDetailQuery.isLoading
                      ? 'Loading scan...'
                      : scanDetailQuery.isError
                        ? 'Unable to load scan details'
                        : (scanDetailQuery.data?.domain ?? 'Scan details')}
                  </h2>
                  {scanDetailQuery.data && (
                    <p className="mt-0.5 text-[12px] text-on-surface-muted">
                      Status: {scanDetailQuery.data.status} · Score:{' '}
                      {scanDetailQuery.data.scoreTotal ?? '—'}/100 (
                      {scanDetailQuery.data.grade ?? '—'}) · Delivery:{' '}
                      {scanDetailQuery.data.scoreDelivery ?? '—'} · Security:{' '}
                      {scanDetailQuery.data.scoreSecurity ?? '—'} · Rules:{' '}
                      {scanDetailQuery.data.rulesVersion ?? 'legacy'}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {scanDetailQuery.isError && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void scanDetailQuery.refetch()}
                    >
                      Retry
                    </Button>
                  )}
                  <button
                    type="button"
                    aria-label="Close scan detail"
                    onClick={() => {
                      setSelectedScanId(null);
                      setExpandedScanCheck(null);
                    }}
                    className="rounded p-1 text-on-surface-muted hover:bg-surface-muted hover:text-on-surface"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {scanDetailQuery.isError && (
                <div
                  role="alert"
                  className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
                >
                  {scanDetailQuery.error instanceof Error
                    ? scanDetailQuery.error.message
                    : 'Failed to load scan details.'}
                </div>
              )}

              {scanDetailQuery.data && (
                <div className="divide-y divide-outline-subtle rounded-lg border border-outline-subtle">
                  {scanDetailQuery.data.checks.length === 0 ? (
                    <p className="p-4 text-[12px] text-on-surface-muted">
                      No per-check records persisted for this scan.
                    </p>
                  ) : (
                    scanDetailQuery.data.checks.map((chk) => {
                      const hasDetails =
                        chk.details !== undefined &&
                        chk.details !== null &&
                        Object.keys(chk.details).length > 0;
                      const isExpanded = expandedScanCheck === chk.checkType;
                      return (
                        <div key={chk.checkType} className="px-4 py-2.5 text-[12px]">
                          <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                            <div className="min-w-0">
                              <span className="font-mono font-semibold text-on-surface">
                                {chk.checkType}
                              </span>{' '}
                              <span className="text-on-surface-muted">
                                ({chk.status})
                              </span>
                              {chk.summary && (
                                <p className="mt-0.5 text-on-surface-subtle">
                                  {chk.summary}
                                </p>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-3">
                              <span className="font-mono text-on-surface">
                                {chk.score ?? '—'}/{chk.maxScore ?? '—'}
                              </span>
                              {hasDetails && (
                                <button
                                  type="button"
                                  aria-expanded={isExpanded}
                                  onClick={() =>
                                    setExpandedScanCheck(
                                      isExpanded ? null : chk.checkType,
                                    )
                                  }
                                  className="text-[11px] font-semibold text-primary hover:underline"
                                >
                                  {isExpanded ? 'Hide evidence' : 'Evidence'}
                                </button>
                              )}
                            </div>
                          </div>
                          {isExpanded && hasDetails && (
                            <pre className="mt-2 max-h-48 overflow-auto rounded border border-outline-subtle bg-surface-subtle p-2.5 font-mono text-[11px] text-on-surface-subtle">
                              {JSON.stringify(chk.details, null, 2)}
                            </pre>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </Card>
          )}

          <Card className="overflow-hidden p-0">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
                    <th scope="col" className="px-6 py-3">
                      Domain
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Score / Grade
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Scope
                    </th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Timestamp
                    </th>
                    <th scope="col" className="px-6 py-3 text-right">
                      Detail
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-subtle text-[13px]">
                  <PlatformScanRows
                    scans={scans}
                    isLoading={scansQuery.isLoading}
                    error={scansQuery.error}
                    onInspect={setSelectedScanId}
                  />
                </tbody>
              </table>
            </div>

            <Pagination
              page={scanPage}
              limit={20}
              total={totalScans}
              onPageChange={setScanPage}
              isLoading={scansQuery.isFetching}
            />
          </Card>
        </>
      )}
    </>
  );
}

export default function AdminOrganisationsPage() {
  return (
    <AdminShell title="Organisations & Global Scans">
      {() => (
        <Suspense fallback={<Card className="p-8" />}>
          <OrganisationsAndScansContent />
        </Suspense>
      )}
    </AdminShell>
  );
}

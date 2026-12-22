'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Check, MailCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/field';
import { PageHeader } from '@/components/ui/page-header';
import { Pagination } from '@/components/ui/pagination';
import { SkeletonRows } from '@/components/ui/skeleton';
import {
  createEmailTest,
  deleteEmailTest,
  getEmailTest,
  listEmailTests,
  type CreateEmailTestResponse,
} from '@/features/email-testing/api/email-testing.api';
import { EmailTestProtectNotice } from '@/features/billing/components/feature-gate-notices';
import { useEntitlements } from '@/features/billing/use-billing';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';

interface DomainOption {
  id: string;
  name: string;
}

export default function EmailTestPage() {
  const { activeWorkspace } = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? '';
  const entitlements = useEntitlements(workspaceId).data;
  const canCreateEmailTest = Boolean(entitlements?.scheduledMonitoring);
  const queryClient = useQueryClient();

  const [selectedDomainId, setSelectedDomainId] = useState('');
  const [page, setPage] = useState(1);
  const [activeSession, setActiveSession] = useState<CreateEmailTestResponse | null>(null);
  const [selectedTestId, setSelectedTestId] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');
  const [actionError, setActionError] = useState<string | null>(null);

  const domainsQuery = useQuery({
    queryKey: ['email-test-domains', workspaceId],
    queryFn: () => apiRequest<{ items: DomainOption[] }>('/domains?limit=50'),
    enabled: Boolean(workspaceId),
  });

  const testsQuery = useQuery({
    queryKey: ['email-tests', workspaceId, page],
    queryFn: () => listEmailTests(workspaceId, page, 10),
    enabled: Boolean(workspaceId),
    refetchInterval: activeSession ? 5000 : false,
  });

  const detailId = selectedTestId ?? activeSession?.id ?? null;
  const detailQuery = useQuery({
    queryKey: ['email-test-detail', workspaceId, detailId],
    queryFn: () => getEmailTest(workspaceId, detailId!),
    enabled: Boolean(workspaceId && detailId),
    refetchInterval: (q) => (q.state.data?.status === 'WAITING' ? 5000 : false),
  });

  const createMutation = useMutation({
    mutationFn: () => createEmailTest(workspaceId, selectedDomainId || undefined),
    onSuccess: (created) => {
      setActionError(null);
      setPage(1);
      setActiveSession(created);
      setSelectedTestId(created.id);
      void queryClient.invalidateQueries({ queryKey: ['email-tests', workspaceId] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (testId: string) => deleteEmailTest(workspaceId, testId),
    onSuccess: ({ id }) => {
      setActionError(null);
      if (activeSession?.id === id) setActiveSession(null);
      if (selectedTestId === id) setSelectedTestId(null);
      void queryClient.invalidateQueries({ queryKey: ['email-tests', workspaceId] });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : 'Could not delete email test.');
    },
  });

  const copyAddress = async (addr: string) => {
    try {
      await navigator.clipboard.writeText(addr);
      setCopyState('copied');
      setTimeout(() => setCopyState('idle'), 2000);
    } catch {
      setCopyState('error');
      setTimeout(() => setCopyState('idle'), 3000);
    }
  };

  const recentItems = testsQuery.data?.items ?? [];
  let recentTestsContent = (
    <EmptyState
      title="No email tests yet"
      description="Generate a test address above and send an email from your store to verify live authentication."
    />
  );
  if (testsQuery.isLoading) {
    recentTestsContent = <SkeletonRows rows={3} label="Loading email tests" />;
  } else if (testsQuery.isError) {
    recentTestsContent = (
      <Alert variant="error">
        {testsQuery.error instanceof Error
          ? testsQuery.error.message
          : 'Could not load recent email tests.'}
      </Alert>
    );
  } else if (recentItems.length > 0) {
    recentTestsContent = (
      <div className="divide-y divide-outline-subtle">
        {recentItems.map((item) => (
          <div
            key={item.id}
            className="flex w-full items-center justify-between gap-3 py-3"
          >
            <button
              type="button"
              onClick={() => setSelectedTestId(item.id)}
              className="min-w-0 flex-1 text-left hover:opacity-80"
            >
              <p className="truncate text-body-sm font-medium text-on-surface">
                {item.subject ?? item.domainName ?? 'Awaiting email'}
              </p>
              <p className="truncate text-caption text-on-surface-muted">
                {item.fromAddress ?? 'Not received yet'} ·{' '}
                {new Date(item.createdAt).toLocaleString()}
              </p>
            </button>
            <div className="flex shrink-0 items-center gap-2">
              {item.score !== null && (
                <span className="text-body-sm font-semibold text-on-surface">
                  {item.score}/100
                </span>
              )}
              <StatusBadge status={item.status} />
              <Button
                size="sm"
                variant="secondary"
                aria-label="Delete email test"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(item.id)}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Real email testing"
        description="Send a real email from your store or mail provider to verify live SPF, DKIM, DMARC alignment, and TLS encryption."
      />

      {entitlements && !canCreateEmailTest ? (
        <EmailTestProtectNotice />
      ) : (
        <Card className="space-y-4">
          {domainsQuery.isError && (
            <Alert variant="warning">
              Could not load domain list; you can still generate a test address.
            </Alert>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-caption font-semibold text-on-surface-muted">
              Domain (optional)
              <Select
                value={selectedDomainId}
                onChange={(e) => setSelectedDomainId(e.target.value)}
                className="mt-1 block w-64"
              >
                <option value="">Any domain</option>
                {(domainsQuery.data?.items ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </label>
            <Button
              onClick={() => createMutation.mutate()}
              disabled={!workspaceId || !canCreateEmailTest || createMutation.isPending}
            >
              <MailCheck className="mr-2 h-4 w-4" aria-hidden="true" />
              {createMutation.isPending ? 'Generating…' : 'New test address'}
            </Button>
          </div>

          {createMutation.isError && (
            <Alert variant="error">
              {createMutation.error instanceof Error
                ? createMutation.error.message
                : 'Could not create email test.'}
            </Alert>
          )}

          {activeSession && (
            <div className="space-y-2 rounded-lg border border-outline-subtle bg-surface-subtle p-4">
              <p className="text-body-sm font-semibold text-on-surface">
                Send a test email to this unique address:
              </p>
              {activeSession.testAddress ? (
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-surface px-2.5 py-1.5 font-mono text-body-sm text-on-surface">
                    {activeSession.testAddress}
                  </code>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void copyAddress(activeSession.testAddress!)}
                  >
                    {copyState === 'copied' ? (
                      <Check className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {copyState === 'copied' ? 'Copied' : 'Copy'}
                  </Button>
                </div>
              ) : (
                <Alert variant="warning">
                  Inbound email testing is not configured on this environment yet. Set{' '}
                  <code>EMAIL_TEST_INBOUND_DOMAIN</code> and webhook secret in the backend.
                </Alert>
              )}
              {copyState === 'error' && (
                <p className="text-caption text-error">
                  Could not copy automatically — please select and copy the address above.
                </p>
              )}
              <p className="text-caption text-on-surface-muted">
                Checks automatically every 5 seconds once the email arrives. If you close this tab
                before copying, generate a new test address. Expires{' '}
                {new Date(activeSession.expiresAt).toLocaleString()}.
              </p>
            </div>
          )}
        </Card>
      )}

      {detailQuery.isError && (
        <Alert variant="error">
          {detailQuery.error instanceof Error
            ? detailQuery.error.message
            : 'Could not load email test details.'}
        </Alert>
      )}

      {detailQuery.data && (
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-h3 font-semibold text-on-surface">
                {detailQuery.data.subject ?? 'Waiting for test email…'}
              </h2>
              <p className="text-caption text-on-surface-muted">
                {detailQuery.data.fromAddress
                  ? `From: ${detailQuery.data.fromAddress}`
                  : 'No message received yet.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {detailQuery.data.headers?.score !== null &&
                detailQuery.data.headers?.score !== undefined && (
                  <span className="text-h3 font-semibold text-on-surface">
                    {detailQuery.data.headers.score}/100
                  </span>
                )}
              <StatusBadge status={detailQuery.data.status} />
            </div>
          </div>

          {detailQuery.data.headers ? (
            <div className="space-y-3">
              <p className="text-body-sm text-on-surface-subtle">
                {detailQuery.data.headers.summary}
              </p>
              <div className="divide-y divide-outline-subtle rounded-lg border border-outline-subtle">
                {detailQuery.data.headers.checks.map((check) => (
                  <div
                    key={check.code}
                    className="flex flex-wrap items-start justify-between gap-2 p-3"
                  >
                    <div>
                      <p className="text-body-sm font-medium text-on-surface">{check.title}</p>
                      <p className="text-caption text-on-surface-muted">{check.summary}</p>
                    </div>
                    <StatusBadge status={check.status} />
                  </div>
                ))}
              </div>
              <details className="rounded-lg border border-outline-subtle bg-surface-subtle p-3 text-caption text-on-surface-muted">
                <summary className="cursor-pointer font-medium text-on-surface">
                  Show technical header details
                </summary>
                <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                  <div>
                    <dt className="font-semibold">SPF domain</dt>
                    <dd className="font-mono">{detailQuery.data.headers.spfDomain ?? '—'}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold">DKIM domain / selector</dt>
                    <dd className="font-mono">
                      {detailQuery.data.headers.dkimDomain ?? '—'}
                      {detailQuery.data.headers.dkimSelector
                        ? ` (${detailQuery.data.headers.dkimSelector})`
                        : ''}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold">Return-Path</dt>
                    <dd className="font-mono">{detailQuery.data.headers.returnPath ?? '—'}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold">Sending IP</dt>
                    <dd className="font-mono">{detailQuery.data.headers.sendingIp ?? '—'}</dd>
                  </div>
                </dl>
              </details>
            </div>
          ) : (
            <p className="text-body-sm text-on-surface-muted">
              Send an email to the generated test address to inspect live authentication headers.
            </p>
          )}
        </Card>
      )}

      <Card className="space-y-4">
        <h2 className="text-h3 font-semibold text-on-surface">Recent email tests</h2>
        {actionError && <Alert variant="error">{actionError}</Alert>}
        {recentTestsContent}
        <Pagination
          page={page}
          limit={10}
          total={testsQuery.data?.total ?? 0}
          onPageChange={setPage}
          isLoading={testsQuery.isFetching}
        />
      </Card>
    </div>
  );
}

'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { StatusBadge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/field';
import { Pagination } from '@/components/ui/pagination';
import { SkeletonRows } from '@/components/ui/skeleton';
import { Tabs } from '@/components/ui/tabs';
import { DateCell } from '@/components/ui/table-cells';
import { formatMoney } from '@/features/billing/money';
import { apiRequest } from '@/lib/api/client';
import { useDebouncedValue } from '@/lib/hooks/use-debounced-value';

type Tab = 'subscriptions' | 'payments' | 'orders' | 'webhook-events';

interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

interface SubscriptionRow {
  id: string;
  status: string;
  quantity: number;
  unitAmountMinor: number;
  currency: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  workspaceName: string;
  ownerEmail: string;
}

interface PaymentRow {
  id: string;
  status: string;
  amountMinor: number;
  currency: string;
  method: string | null;
  createdAt: string;
  kind: 'PROTECT' | 'DONE_FOR_YOU';
  workspaceName: string | null;
  customerEmail: string | null;
}

interface OrderRow {
  id: string;
  status: string;
  customerEmail: string;
  domainName: string | null;
  amountMinor: number;
  currency: string;
  createdAt: string;
  paidAt: string | null;
  workspaceName: string | null;
  serviceJobId: string | null;
  serviceJobStatus: string | null;
}

interface WebhookEventRow {
  id: string;
  providerEventId: string;
  type: string;
  receivedAt: string;
  processedAt: string | null;
  error: string | null;
  reconciliationStatus: 'NEEDS_REVIEW' | 'RESOLVED' | null;
  payloadRedactedAt: string | null;
}

interface Overview {
  subscriptions: Array<{ status: string; count: number; protectedDomains: number }>;
  orders: Array<{ status: string; count: number }>;
  payments: Array<{ status: string; currency: string; count: number; totalMinor: number }>;
}

const TABS: ReadonlyArray<{ id: Tab; label: string; statuses: readonly string[] }> = [
  {
    id: 'subscriptions',
    label: 'Protect subscriptions',
    statuses: ['INCOMPLETE', 'INCOMPLETE_EXPIRED', 'TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED', 'CANCELED'],
  },
  { id: 'payments', label: 'Payments', statuses: ['SUCCEEDED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'] },
  {
    id: 'orders',
    label: 'Done for You orders',
    statuses: ['PENDING', 'PAID', 'FAILED', 'CANCELED', 'REFUNDED', 'PARTIALLY_REFUNDED'],
  },
  {
    id: 'webhook-events',
    label: 'Webhook events',
    statuses: ['NEEDS_REVIEW', 'RESOLVED'],
  },
];

const money = (minor: number, currency: string) => formatMoney(minor, currency);

const SUB_COLUMNS: DataTableColumn<SubscriptionRow>[] = [
  { id: 'workspace', header: 'Workspace', primary: true, cell: (r) => r.workspaceName },
  { id: 'owner', header: 'Owner', cell: (r) => r.ownerEmail },
  {
    id: 'status',
    header: 'Status',
    cell: (r) => (
      <span className="flex flex-wrap items-center gap-2">
        <StatusBadge status={r.status} />
        {r.cancelAtPeriodEnd && <span className="text-caption text-on-surface-muted">Cancels at period end</span>}
      </span>
    ),
  },
  { id: 'qty', header: 'Protected domains', align: 'right', cell: (r) => r.quantity },
  {
    id: 'mrr',
    header: 'Monthly',
    align: 'right',
    cell: (r) => money(r.quantity * r.unitAmountMinor, r.currency),
  },
  { id: 'end', header: 'Period ends', cell: (r) => <DateCell value={r.currentPeriodEnd} /> },
];

const PAYMENT_COLUMNS: DataTableColumn<PaymentRow>[] = [
  { id: 'date', header: 'Date', primary: true, cell: (r) => <DateCell value={r.createdAt} /> },
  { id: 'kind', header: 'Type', cell: (r) => (r.kind === 'PROTECT' ? 'Protect' : 'Done for You') },
  { id: 'who', header: 'Workspace / customer', cell: (r) => r.workspaceName ?? r.customerEmail },
  { id: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
  { id: 'method', header: 'Method', cell: (r) => r.method },
  { id: 'amount', header: 'Amount', align: 'right', cell: (r) => money(r.amountMinor, r.currency) },
];

function buildOrderColumns(
  onConfirm: (orderId: string) => void,
  confirmingId: string | null,
): DataTableColumn<OrderRow>[] {
  return [
    { id: 'date', header: 'Ordered', primary: true, cell: (r) => <DateCell value={r.createdAt} /> },
    { id: 'customer', header: 'Customer', cell: (r) => r.customerEmail },
    { id: 'domain', header: 'Domain', cell: (r) => r.domainName },
    { id: 'workspace', header: 'Workspace', cell: (r) => r.workspaceName },
    { id: 'status', header: 'Payment', cell: (r) => <StatusBadge status={r.status} /> },
    {
      id: 'job',
      header: 'Service job',
      cell: (r) => {
        if (!r.serviceJobStatus) return null;
        if (r.serviceJobId) {
          return (
            <Link
              href={`/admin/service-jobs?jobId=${encodeURIComponent(r.serviceJobId)}`}
              className="inline-flex hover:opacity-80"
            >
              <StatusBadge status={r.serviceJobStatus} />
            </Link>
          );
        }
        return <StatusBadge status={r.serviceJobStatus} />;
      },
    },
    { id: 'amount', header: 'Amount', align: 'right', cell: (r) => money(r.amountMinor, r.currency) },
    {
      id: 'actions',
      header: 'Actions',
      cell: (r) =>
        r.status === 'PENDING' || r.status === 'CANCELED' ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={confirmingId === r.id}
            onClick={() => onConfirm(r.id)}
          >
            {confirmingId === r.id ? 'Checking…' : 'Check payment'}
          </Button>
        ) : null,
    },
  ];
}

function errorText(error: unknown): string | null {
  if (!error) return null;
  return error instanceof Error ? error.message : 'Unable to load billing data.';
}

function Stat({ label, value, hint }: Readonly<{ label: string; value: string; hint?: string }>) {
  return (
    <Card>
      <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">{label}</p>
      <p className="mt-1 text-h2 font-bold text-on-surface">{value}</p>
      {hint && <p className="text-caption text-on-surface-muted">{hint}</p>}
    </Card>
  );
}

function buildWebhookColumns(
  onReplay: (eventId: string) => void,
  replayingId: string | null,
): DataTableColumn<WebhookEventRow>[] {
  return [
    { id: 'date', header: 'Received', primary: true, cell: (r) => <DateCell value={r.receivedAt} /> },
    { id: 'type', header: 'Event', cell: (r) => r.type },
    { id: 'eventId', header: 'Provider ID', cell: (r) => <span className="font-mono text-caption">{r.providerEventId}</span> },
    { id: 'status', header: 'Status', cell: (r) => (r.reconciliationStatus ? <StatusBadge status={r.reconciliationStatus} /> : '—') },
    { id: 'error', header: 'Error', cell: (r) => <span className="text-caption text-on-surface-muted">{r.error ?? '—'}</span> },
    {
      id: 'actions',
      header: 'Actions',
      cell: (r) =>
        r.reconciliationStatus === 'NEEDS_REVIEW' && !r.payloadRedactedAt ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={replayingId === r.id}
            onClick={() => onReplay(r.id)}
          >
            {replayingId === r.id ? 'Replaying…' : 'Replay'}
          </Button>
        ) : null,
    },
  ];
}

function OverviewStats() {
  const q = useQuery({
    queryKey: ['admin', 'billing', 'overview'],
    queryFn: () => apiRequest<Overview>('/admin/billing/overview'),
  });
  if (q.isError) {
    return (
      <Alert
        variant="error"
        action={
          <Button size="sm" variant="secondary" onClick={() => void q.refetch()}>
            Retry
          </Button>
        }
      >
        {errorText(q.error)}
      </Alert>
    );
  }
  if (q.isLoading) {
    return <SkeletonRows rows={2} label="Loading billing overview" />;
  }
  const subs = q.data?.subscriptions ?? [];
  const count = (...s: string[]) => subs.filter((x) => s.includes(x.status)).reduce((n, x) => n + x.count, 0);
  const domains = subs.filter((x) => x.status === 'ACTIVE').reduce((n, x) => n + x.protectedDomains, 0);
  const paid = (q.data?.payments ?? []).filter((p) => p.status === 'SUCCEEDED');
  const revenue = paid.map((p) => money(p.totalMinor, p.currency)).join(' + ') || money(0, 'GBP');
  const awaiting = (q.data?.orders ?? []).filter((o) => o.status === 'PENDING').reduce((n, o) => n + o.count, 0);
  const v = (n: number) => (q.data ? String(n) : '—');
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
      <Stat label="Active Protect" value={v(count('ACTIVE', 'TRIALING'))} hint={q.data ? `${domains} protected domains` : undefined} />
      <Stat label="Needs attention" value={v(count('PAST_DUE', 'UNPAID'))} hint="Past due or unpaid" />
      <Stat label="Pending payment" value={v(count('INCOMPLETE'))} hint="Awaiting confirmation" />
      <Stat label="Collected" value={q.data ? revenue : '—'} hint="Succeeded payments" />
      <Stat label="Unpaid DFY orders" value={v(awaiting)} />
    </div>
  );
}

/** Read-only platform billing view for ADMIN users. Mutations stay in Stripe / the customer's workspace. */
export function AdminBillingManagement() {
  return (
    <Suspense fallback={<SkeletonRows rows={4} label="Loading billing records" />}>
      <AdminBillingManagementInner />
    </Suspense>
  );
}

function AdminBillingManagementInner() {
  const sp = useSearchParams();
  const qc = useQueryClient();
  const initialTab = sp?.get('tab') ?? null;
  const validTab: Tab =
    initialTab === 'payments' ||
    initialTab === 'orders' ||
    initialTab === 'subscriptions' ||
    initialTab === 'webhook-events'
      ? initialTab
      : 'subscriptions';
  const [tab, setTab] = useState<Tab>(validTab);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState(sp?.get('search') ?? '');
  const [confirmMsg, setConfirmMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const debounced = useDebouncedValue(search, 300);
  const active = TABS.find((t) => t.id === tab) ?? TABS[0];

  const confirmOrder = useMutation({
    mutationFn: (orderId: string) =>
      apiRequest(`/admin/service-jobs/orders/${orderId}/confirm-checkout`, { method: 'POST' }),
    onSuccess: () => {
      setConfirmMsg({ kind: 'success', text: 'Order reconciled with Stripe.' });
      void qc.invalidateQueries({ queryKey: ['admin', 'billing'] });
    },
    onError: (e) => {
      setConfirmMsg({
        kind: 'error',
        text: e instanceof Error ? e.message : 'Could not confirm order payment.',
      });
    },
  });
  const replayWebhook = useMutation({
    mutationFn: (eventId: string) =>
      apiRequest(`/admin/billing/webhook-events/${eventId}/replay`, { method: 'POST' }),
    onSuccess: () => {
      setConfirmMsg({ kind: 'success', text: 'Webhook event replayed and reconciled.' });
      void qc.invalidateQueries({ queryKey: ['admin', 'billing'] });
    },
    onError: (e) => {
      setConfirmMsg({
        kind: 'error',
        text: e instanceof Error ? e.message : 'Could not replay webhook event.',
      });
    },
  });
  const webhookColumns = buildWebhookColumns(
    (eventId) => {
      setConfirmMsg(null);
      replayWebhook.mutate(eventId);
    },
    replayWebhook.isPending ? (replayWebhook.variables ?? null) : null,
  );
  const orderColumns = buildOrderColumns(
    (orderId) => {
      setConfirmMsg(null);
      confirmOrder.mutate(orderId);
    },
    confirmOrder.isPending ? (confirmOrder.variables ?? null) : null,
  );

  const params = new URLSearchParams({ page: String(page), limit: '20' });
  if (status) {
    params.set(tab === 'webhook-events' ? 'reconciliationStatus' : 'status', status);
  }
  if (tab !== 'webhook-events' && debounced.trim()) params.set('search', debounced.trim());

  const list = useQuery({
    queryKey: ['admin', 'billing', tab, page, status, debounced],
    queryFn: () =>
      apiRequest<Paged<SubscriptionRow | PaymentRow | OrderRow | WebhookEventRow>>(
        `/admin/billing/${tab}?${params.toString()}`,
      ),
    placeholderData: (prev) => prev,
  });

  const switchTab = (next: Tab) => {
    setTab(next);
    setPage(1);
    setStatus('');
    setSearch('');
  };
  const hasFilters = Boolean(status || search);
  const rows = list.data?.items ?? [];
  const shared = {
    getRowKey: (r: { id: string }) => r.id,
    isLoading: list.isLoading,
    error: errorText(list.error),
    onRetry: () => void list.refetch(),
    emptyTitle: 'No records match these filters.',
  };

  let searchPlaceholder = 'Email, domain or workspace';
  if (tab === 'subscriptions') searchPlaceholder = 'Workspace or owner email';
  else if (tab === 'payments') searchPlaceholder = 'Workspace or customer email';
  return (
    <div className="space-y-6">
      <p className="text-body-sm text-on-surface-muted">
        Read-only view of subscriptions, payments and Done for You orders across all workspaces. Refunds and cancellations are handled in Stripe.
      </p>
      <OverviewStats />
      <Tabs
        label="Billing records"
        idPrefix="admin-billing"
        value={tab}
        onChange={(k) => switchTab(k as Tab)}
        items={TABS.map((t) => ({ key: t.id, label: t.label }))}
      />
      <div id={`admin-billing-panel-${tab}`} role="tabpanel" aria-labelledby={`admin-billing-tab-${tab}`} className="space-y-4">
        <Card className="flex flex-wrap items-end gap-3">
          <label className="text-caption font-semibold text-on-surface-muted">
            Search
            <Input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder={searchPlaceholder}
              className="mt-1 block w-64 rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm font-normal"
            />
          </label>
          <label className="text-caption font-semibold text-on-surface-muted">
            Status
            <Select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              className="mt-1 block w-auto rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm font-normal"
            >
              <option value="">All</option>
              {active.statuses.map((s) => (
                <option key={s} value={s}>
                  {s.replaceAll('_', ' ')}
                </option>
              ))}
            </Select>
          </label>
          {hasFilters && (
            <ClearFiltersButton
              onClick={() => {
                setStatus('');
                setSearch('');
                setPage(1);
              }}
            />
          )}
        </Card>
        <Card className="overflow-hidden" padding="none">
          {tab === 'subscriptions' && (
            <DataTable caption="Protect subscriptions" columns={SUB_COLUMNS} rows={rows as SubscriptionRow[]} loadingLabel="Loading subscriptions" {...shared} />
          )}
          {tab === 'payments' && (
            <DataTable caption="Payments" columns={PAYMENT_COLUMNS} rows={rows as PaymentRow[]} loadingLabel="Loading payments" {...shared} />
          )}
          {tab === 'orders' && (
            <div className="space-y-2">
              {confirmMsg && (
                <div className="px-4 pt-4">
                  <Alert variant={confirmMsg.kind}>{confirmMsg.text}</Alert>
                </div>
              )}
              <DataTable caption="Done for You orders" columns={orderColumns} rows={rows as OrderRow[]} loadingLabel="Loading orders" {...shared} />
            </div>
          )}
          {tab === 'webhook-events' && (
            <div className="space-y-2">
              {confirmMsg && (
                <div className="px-4 pt-4">
                  <Alert variant={confirmMsg.kind}>{confirmMsg.text}</Alert>
                </div>
              )}
              <DataTable caption="Stripe webhook reconciliation events" columns={webhookColumns} rows={rows as WebhookEventRow[]} loadingLabel="Loading webhook events" {...shared} />
            </div>
          )}
          <Pagination page={page} limit={20} total={list.data?.total ?? 0} onPageChange={setPage} isLoading={list.isFetching} />
        </Card>
      </div>
    </div>
  );
}

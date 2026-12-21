import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AdminDnsFixesPage from '@/app/(admin)/admin/dns-fixes/page';
import * as api from '@/features/pro/api/pro.api';
import {
  expiryText,
  FixProposalsCard,
  PendingFixesBanner,
  RequestHelpCard,
} from '@/features/pro/components/fix-proposals';
import { DnsHelpSection } from '@/features/pro/components/done-for-you-help-cta';
import { DnsFixPanel } from '@/features/pro/components/dns-fix-panel';

jest.mock('@/features/pro/api/pro.api', () => ({
  ...jest.requireActual('@/features/pro/api/pro.api'),
  fetchFixProposals: jest.fn(),
  decideFixProposal: jest.fn(),
  adminFetchDnsFixes: jest.fn(),
  adminPreviewDnsFix: jest.fn(),
  adminProposeDnsFix: jest.fn(),
  adminCloseDnsFix: jest.fn(),
  adminApplyDnsFix: jest.fn(),
  requestDnsHelp: jest.fn(),
  fetchHelpEligibility: jest.fn(),
}));
const m = api as jest.Mocked<typeof api>;

const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>,
  );

const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
const proposal = (over: Partial<api.FixProposal> = {}): api.FixProposal => ({
  id: 'p1',
  workspaceId: 'ws-1',
  workspaceName: 'Acme',
  domainId: 'd1',
  domain: 'shop.example',
  status: 'PROPOSED',
  requestNote: null,
  requestedBy: 'a@b.c',
  action: 'DMARC_SET_POLICY',
  service: null,
  changes: [
    { op: 'update', type: 'TXT', name: '_dmarc.shop.example', before: 'v=DMARC1; p=none', after: 'v=DMARC1; p=reject' },
  ],
  resultNote: null,
  expiresAt: future,
  createdAt: '2026-12-14T00:00:00Z',
  appliedAt: null,
  adminApplyAuthorized: false,
  adminApplyAuthorizedAt: null,
  appliedByStaff: false,
  ...over,
});

beforeEach(() => jest.resetAllMocks());

describe('PendingFixesBanner', () => {
  it('shows the exact diff and expiry, and approves only on click', async () => {
    m.fetchFixProposals.mockResolvedValue([proposal()]);
    m.decideFixProposal.mockResolvedValue(proposal({ status: 'APPLIED' }));
    wrap(<PendingFixesBanner workspaceId="ws-1" canDecide />);
    const banner = await screen.findByTestId('pending-fixes-banner');
    expect(banner).toHaveTextContent('A fix is waiting for your approval');
    expect(banner).toHaveTextContent('− v=DMARC1; p=none');
    expect(banner).toHaveTextContent('+ v=DMARC1; p=reject');
    expect(banner).toHaveTextContent(/expires in 3 days/);
    expect(m.decideFixProposal).not.toHaveBeenCalled();
    fireEvent.click(within(banner).getByRole('button', { name: 'Approve and apply' }));
    await waitFor(() =>
      expect(m.decideFixProposal).toHaveBeenCalledWith('ws-1', 'p1', 'approve', undefined),
    );
  });

  it('DMARC enforcement needs an explicit tick and sends the policy and evidence snapshot', async () => {
    m.fetchFixProposals.mockResolvedValue([
      proposal({
        enforcement: {
          policy: 'reject',
          snapshotId: 'snap-9',
          readinessStatus: 'READY_FOR_REJECT',
          computedAt: '2026-12-10T00:00:00Z',
        },
      }),
    ]);
    m.decideFixProposal.mockResolvedValue(proposal({ status: 'APPLIED' }));
    wrap(<PendingFixesBanner workspaceId="ws-1" canDecide />);
    const card = await screen.findByTestId('dmarc-enforcement-approval');
    const approve = within(card).getByRole('button', {
      name: 'Start blocking fake emails',
    });
    expect(approve).toBeDisabled();
    fireEvent.click(within(card).getByRole('checkbox'));
    expect(approve).toBeEnabled();
    fireEvent.click(approve);
    await waitFor(() =>
      expect(m.decideFixProposal).toHaveBeenCalledWith('ws-1', 'p1', 'approve', {
        policy: 'reject',
        snapshotId: 'snap-9',
      }),
    );
  });

  it('gives non-approvers no buttons', async () => {
    m.fetchFixProposals.mockResolvedValue([proposal()]);
    wrap(<PendingFixesBanner workspaceId="ws-1" canDecide={false} />);
    const banner = await screen.findByTestId('pending-fixes-banner');
    expect(within(banner).queryByRole('button')).toBeNull();
    expect(banner).toHaveTextContent(/owner or admin/);
  });

  it('renders nothing without a live PROPOSED fix for the domain', async () => {
    m.fetchFixProposals.mockResolvedValue([
      proposal({ status: 'APPLIED' }),
      proposal({ id: 'p2', domainId: 'other' }),
      proposal({ id: 'p3', expiresAt: '2020-01-01T00:00:00Z' }),
    ]);
    wrap(<PendingFixesBanner workspaceId="ws-1" canDecide domainId="d1" />);
    await waitFor(() => expect(m.fetchFixProposals).toHaveBeenCalled());
    expect(screen.queryByTestId('pending-fixes-banner')).toBeNull();
  });

  it('words expiry relative to now', () => {
    const now = Date.parse('2026-12-15T12:00:00Z');
    expect(expiryText('2026-12-15T20:00:00Z', now)).toMatch(/^expires today/);
    expect(expiryText('2026-12-10T00:00:00Z', now)).toMatch(/^expired/);
  });
});

const adminFix = (over: Partial<api.AdminDnsFix> = {}): api.AdminDnsFix => ({
  ...proposal({ status: 'REQUESTED', action: null, changes: null, expiresAt: null }),
  domainVerified: true,
  serviceJobId: 'job-1',
  jobStatus: 'IN_PROGRESS',
  orderStatus: 'PAID',
  billing: 'DFY',
  cloudflare: { connected: true, connectionCount: 1, connectionLabel: 'Main', zoneBound: true, zoneName: 'shop.example' },
  scan: {
    score: 61,
    grade: 'C',
    scannedAt: '2026-12-14T00:00:00Z',
    checks: [{ type: 'DMARC', status: 'WARNING', summary: 'Policy is none', records: ['v=DMARC1; p=none'] }],
  },
  ...over,
});
const list = (items: api.AdminDnsFix[]): api.AdminDnsFixList => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
  counts: { REQUESTED: items.length },
});

describe('Admin DNS fixes page', () => {
  it('shows diagnostics and filters by status tab', async () => {
    m.adminFetchDnsFixes.mockResolvedValue(list([adminFix()]));
    wrap(<AdminDnsFixesPage />);
    const diag = await screen.findByTestId('dns-fix-diagnostics');
    expect(diag).toHaveTextContent('verified');
    expect(diag).toHaveTextContent('connected (Main)');
    expect(diag).toHaveTextContent('C (61/100)');
    expect(diag).toHaveTextContent('v=DMARC1; p=none');
    fireEvent.click(screen.getByRole('tab', { name: /Proposed/ }));
    await waitFor(() =>
      expect(m.adminFetchDnsFixes).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'PROPOSED', page: 1 }),
      ),
    );
  });

  it('requires a preview before the proposal can be sent, and blocks a blocked plan', async () => {
    m.adminFetchDnsFixes.mockResolvedValue(list([adminFix()]));
    m.adminPreviewDnsFix.mockResolvedValue({
      zone: 'shop.example',
      blocked: null,
      changes: [{ op: 'update', type: 'TXT', name: '_dmarc.shop.example', before: 'a', after: 'b' }],
    });
    m.adminProposeDnsFix.mockResolvedValue(proposal());
    wrap(<AdminDnsFixesPage />);
    await screen.findByTestId('admin-dns-fix');
    expect(screen.queryByRole('button', { name: 'Propose fix' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Fix action'), {
      target: { value: 'DMARC_SET_POLICY' },
    });
    fireEvent.change(screen.getByLabelText('DMARC policy'), {
      target: { value: 'reject' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    const preview = await screen.findByTestId('dns-fix-preview');
    expect(m.adminPreviewDnsFix).toHaveBeenCalledWith('p1', {
      action: 'DMARC_SET_POLICY',
      policy: 'reject',
      rua: undefined,
    });
    expect(preview).toHaveTextContent('+ b');
    expect(m.adminProposeDnsFix).not.toHaveBeenCalled();
    fireEvent.click(within(preview).getByRole('button', { name: 'Propose fix' }));
    await waitFor(() => expect(m.adminProposeDnsFix).toHaveBeenCalledTimes(1));
  });

  it('disables proposing when the preview is blocked', async () => {
    m.adminFetchDnsFixes.mockResolvedValue(list([adminFix()]));
    m.adminPreviewDnsFix.mockResolvedValue({
      zone: 'shop.example',
      blocked: 'Two SPF records exist.',
      changes: [],
    });
    wrap(<AdminDnsFixesPage />);
    await screen.findByTestId('admin-dns-fix');
    fireEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    const preview = await screen.findByTestId('dns-fix-preview');
    expect(preview).toHaveTextContent('Two SPF records exist.');
    expect(within(preview).getByRole('button', { name: 'Propose fix' })).toBeDisabled();
  });
});

describe('Direct apply (customer-authorised)', () => {
  const preview = {
    zone: 'shop.example',
    blocked: null,
    changes: [
      { op: 'update' as const, type: 'TXT', name: '_dmarc.shop.example', before: 'a', after: 'b' },
    ],
  };

  it('hides Apply Fix Now when the customer has not authorised it', async () => {
    m.adminFetchDnsFixes.mockResolvedValue(list([adminFix()]));
    m.adminPreviewDnsFix.mockResolvedValue(preview);
    wrap(<AdminDnsFixesPage />);
    await screen.findByTestId('admin-dns-fix');
    expect(screen.getByTestId('direct-apply-status')).toHaveTextContent(
      /has not authorised/,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    await screen.findByTestId('dns-fix-preview');
    expect(screen.queryByRole('button', { name: 'Apply Fix Now' })).toBeNull();
  });

  it('applies exactly the previewed diff, only after confirmation', async () => {
    m.adminFetchDnsFixes.mockResolvedValue(
      list([adminFix({ adminApplyAuthorized: true, adminApplyAuthorizedAt: '2026-12-14T00:00:00Z' })]),
    );
    m.adminPreviewDnsFix.mockResolvedValue(preview);
    m.adminApplyDnsFix.mockResolvedValue(proposal({ status: 'APPLIED' }));
    wrap(<AdminDnsFixesPage />);
    await screen.findByTestId('admin-dns-fix');
    expect(screen.getByTestId('direct-apply-status')).toHaveTextContent(
      /authorised direct apply/,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    await screen.findByTestId('dns-fix-preview');
    fireEvent.click(screen.getByRole('button', { name: 'Apply Fix Now' }));
    expect(m.adminApplyDnsFix).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, apply now' }));
    await waitFor(() =>
      expect(m.adminApplyDnsFix).toHaveBeenCalledWith(
        'p1',
        { action: 'SPF_USE_HOSTED' },
        preview.changes,
      ),
    );
  });

  it('RequestHelpCard sends consent only when the box is ticked (default off)', async () => {
    m.requestDnsHelp.mockResolvedValue(proposal({ status: 'REQUESTED' }));
    wrap(<RequestHelpCard workspaceId="ws-1" domainId="d1" />);
    const box = screen.getByTestId('allow-admin-apply');
    expect(box).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Request our help' }));
    await waitFor(() =>
      expect(m.requestDnsHelp).toHaveBeenLastCalledWith('d1', '', false),
    );
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Request our help' }));
    await waitFor(() =>
      expect(m.requestDnsHelp).toHaveBeenLastCalledWith('d1', '', true),
    );
  });

  it('customer sees a staff-applied fix with its exact diff', async () => {
    m.fetchFixProposals.mockResolvedValue([
      proposal({
        status: 'APPLIED',
        appliedByStaff: true,
        adminApplyAuthorized: true,
        appliedAt: '2026-12-15T00:00:00Z',
      }),
    ]);
    wrap(<FixProposalsCard workspaceId="ws-1" canDecide />);
    const note = await screen.findByTestId('applied-by-staff');
    expect(note).toHaveTextContent('Applied by Sendora staff under your authorisation');
    expect(note).toHaveTextContent('+ v=DMARC1; p=reject');
  });
});

describe('Done for You gate on help requests (UI)', () => {
  it('shows the request form when a paid Done for You job covers the domain', async () => {
    m.fetchHelpEligibility.mockResolvedValue({ eligible: true, serviceJobId: 'job-1' });
    wrap(<DnsHelpSection workspaceId="ws-1" domainId="d1" />);
    expect(await screen.findByTestId('request-help-card')).toBeInTheDocument();
    expect(screen.queryByTestId('dfy-help-cta')).not.toBeInTheDocument();
  });

  it('replaces the request form with a Done for You CTA when unpaid', async () => {
    m.fetchHelpEligibility.mockResolvedValue({ eligible: false, serviceJobId: null });
    wrap(<DnsHelpSection workspaceId="ws-1" domainId="d1" />);
    const cta = await screen.findByTestId('dfy-help-cta');
    expect(screen.queryByRole('button', { name: 'Request our help' })).not.toBeInTheDocument();
    expect(within(cta).getByRole('link', { name: 'Get Done for You' })).toHaveAttribute(
      'href',
      '/dashboard/orders/new?domainId=d1',
    );
  });

  it('keeps Fix with Cloudflare available while gating team help', async () => {
    m.fetchHelpEligibility.mockResolvedValue({ eligible: false, serviceJobId: null });
    m.fetchFixProposals.mockResolvedValue([]);
    wrap(<DnsFixPanel workspaceId="ws-1" domainId="d1" canManage canRequest />);
    expect(screen.getByRole('link', { name: 'Fix with Cloudflare' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Request team help' }));
    expect(await screen.findByTestId('dfy-help-cta')).toBeInTheDocument();
    expect(screen.queryByTestId('request-help-card')).not.toBeInTheDocument();
  });
});

describe('admin DNS fix billing context', () => {
  it('shows paid Done for You context', async () => {
    m.adminFetchDnsFixes.mockResolvedValue(list([adminFix()]));
    wrap(<AdminDnsFixesPage />);
    expect(await screen.findByTestId('dns-fix-billing')).toHaveTextContent('Done for You (paid)');
    expect(screen.getByTestId('dns-fix-billing')).toHaveTextContent('order PAID');
  });

  it('flags a request with no paid order and explains staff cannot act', async () => {
    m.adminFetchDnsFixes.mockResolvedValue(
      list([adminFix({ billing: 'UNLINKED', serviceJobId: null, jobStatus: null, orderStatus: null })]),
    );
    wrap(<AdminDnsFixesPage />);
    const badge = await screen.findByTestId('dns-fix-billing');
    expect(badge).toHaveTextContent('No paid Done for You order');
    expect(badge).toHaveTextContent(/cannot propose or apply/i);
  });

  it('shows DMARC enforcement evidence and can filter to unpaid requests', async () => {
    m.adminFetchDnsFixes.mockResolvedValue(
      list([
        adminFix({
          enforcement: { policy: 'reject', snapshotId: 'snap-1', readinessStatus: 'READY', computedAt: '2026-12-01T00:00:00Z' },
        }),
      ]),
    );
    wrap(<AdminDnsFixesPage />);
    expect(await screen.findByTestId('dns-fix-enforcement')).toHaveTextContent('p=reject');
    fireEvent.click(screen.getByTestId('dns-fixes-unpaid-filter'));
    await waitFor(() =>
      expect(m.adminFetchDnsFixes).toHaveBeenLastCalledWith(
        expect.objectContaining({ billing: 'UNLINKED' }),
      ),
    );
  });
});

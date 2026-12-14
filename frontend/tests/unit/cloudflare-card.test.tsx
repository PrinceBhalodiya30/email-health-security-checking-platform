import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import * as api from '@/features/pro/api/pro.api';
import { CloudflareCard } from '@/features/pro/components/cloudflare-card';
import { ApiError } from '@/lib/api/client';

jest.mock('@/features/pro/api/pro.api');
jest.mock('@/features/auth/current-user', () => ({
  useCurrentUser: () => ({ id: 'user-1' }),
}));
const rescanMock = jest.fn();
jest.mock('@/features/scanner/hooks/use-public-scan', () => ({
  useCreateUserScanMutation: () => ({
    mutateAsync: rescanMock,
    isPending: false,
  }),
}));

const m = api as jest.Mocked<typeof api>;
const TOKEN = 'cf_secret_token_0123456789abcdef';

const state = (over: Partial<api.CloudflareDomainState> = {}): api.CloudflareDomainState => ({
  configured: true,
  connected: true,
  tokenLast4: 'cdef',
  lastVerifiedAt: null,
  domainName: 'shop.example',
  domainVerified: true,
  zone: { zoneId: 'zone1', zoneName: 'shop.example', verifiedAt: '2026-12-14T00:00:00Z' },
  ...over,
});

const fixes: api.CloudflareFixList = {
  services: [
    { key: 'google', label: 'Google Workspace' },
    { key: 'mailgun', label: 'Mailgun' },
  ],
  fixes: [
    {
      action: 'SPF_ADD_SERVICE',
      title: 'Add a sending service to your SPF record',
      description: 'Adds one include.',
      needsService: true,
      recommended: true,
      available: true,
      unavailableReason: null,
    },
    {
      action: 'DMARC_USE_HOSTED',
      title: 'Point DMARC at your hosted record',
      description: 'Adds a CNAME.',
      needsService: false,
      recommended: false,
      available: false,
      unavailableReason: 'Create the hosted DMARC record for this domain first.',
    },
  ],
};

const plan: api.CloudflarePlan = {
  zone: 'shop.example',
  blocked: null,
  changes: [
    {
      op: 'update',
      type: 'TXT',
      name: 'shop.example',
      before: 'v=spf1 include:mailgun.org -all',
      after: 'v=spf1 include:mailgun.org include:_spf.google.com -all',
    },
  ],
};

function renderCard(ui: ReactNode = null) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      {ui ?? <CloudflareCard workspaceId="ws-1" domainId="dom-1" canManage />}
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.resetAllMocks();
  m.fetchCloudflareDomainState.mockResolvedValue(state());
  m.fetchCloudflareFixes.mockResolvedValue(fixes);
  m.fetchCloudflareHistory.mockResolvedValue([]);
  m.fetchCloudflareZones.mockResolvedValue({
    accessibleZones: 1,
    selectedZoneId: null,
    zones: [{ id: 'zone1', name: 'shop.example', status: 'active' }],
  });
  rescanMock.mockResolvedValue({ scanId: 'scan-9' });
});

async function previewSpf() {
  const row = await screen.findByTestId('cloudflare-fix-SPF_ADD_SERVICE');
  fireEvent.click(within(row).getByRole('button', { name: 'Preview changes' }));
  return screen.findByTestId('cloudflare-plan');
}

describe('CloudflareCard', () => {
  it('renders nothing for users who cannot manage the workspace and makes no calls', () => {
    renderCard(<CloudflareCard workspaceId="ws-1" domainId="dom-1" canManage={false} />);
    expect(screen.queryByTestId('cloudflare-card')).toBeNull();
    expect(m.fetchCloudflareDomainState).not.toHaveBeenCalled();
  });

  it('explains that the server is not configured', async () => {
    m.fetchCloudflareDomainState.mockResolvedValue(state({ configured: false, connected: false, zone: null }));
    renderCard();
    expect(await screen.findByText(/no Cloudflare encryption key/)).toBeInTheDocument();
  });

  it('asks to verify the domain before offering Cloudflare', async () => {
    m.fetchCloudflareDomainState.mockResolvedValue(state({ domainVerified: false, connected: false, zone: null }));
    renderCard();
    expect(await screen.findByText(/Verify ownership of shop.example first/)).toBeInTheDocument();
    expect(screen.queryByTestId('cloudflare-connect')).toBeNull();
  });

  describe('connecting', () => {
    beforeEach(() => {
      m.fetchCloudflareDomainState.mockResolvedValue(state({ connected: false, tokenLast4: null, zone: null }));
    });

    it('shows a masked token field, least-privilege guidance, and disables Connect for short input', async () => {
      renderCard();
      const input = await screen.findByLabelText('Cloudflare API token');
      expect(input).toHaveAttribute('type', 'password');
      expect(input).toHaveAttribute('autocomplete', 'off');
      expect(screen.getByText(/Zone → DNS → Edit/)).toBeInTheDocument();
      expect(screen.getByText(/does not change any DNS record/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
    });

    it('sends the trimmed token once, clears the field and reloads state', async () => {
      m.connectCloudflare.mockResolvedValue({
        configured: true,
        connected: true,
        tokenLast4: 'cdef',
        lastVerifiedAt: null,
        accessibleZones: 1,
      });
      renderCard();
      const input = await screen.findByLabelText('Cloudflare API token');
      fireEvent.change(input, { target: { value: `  ${TOKEN}  ` } });
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
      await waitFor(() => expect(m.connectCloudflare).toHaveBeenCalledWith('ws-1', TOKEN));
      expect(m.connectCloudflare).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(m.fetchCloudflareDomainState.mock.calls.length).toBeGreaterThan(1));
      expect(document.body.innerHTML).not.toContain(TOKEN);
    });

    it('shows the server message for an invalid token and a missing permission', async () => {
      m.connectCloudflare.mockRejectedValueOnce(new ApiError(400, 'Cloudflare rejected this API token. Check it is active and copied in full.'));
      renderCard();
      const input = await screen.findByLabelText('Cloudflare API token');
      fireEvent.change(input, { target: { value: TOKEN } });
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(/rejected this API token/);

      m.connectCloudflare.mockRejectedValueOnce(new ApiError(422, 'The token is valid but cannot list zones. Add Zone → Zone → Read for the zone you want to fix.'));
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Zone → Zone → Read/));
    });

    it('explains rate limiting', async () => {
      m.connectCloudflare.mockRejectedValueOnce(new ApiError(429, 'x', 30));
      renderCard();
      fireEvent.change(await screen.findByLabelText('Cloudflare API token'), { target: { value: TOKEN } });
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(/Too many requests. Try again in 30s/);
    });
  });

  describe('choosing a zone', () => {
    beforeEach(() => {
      m.fetchCloudflareDomainState.mockResolvedValue(state({ zone: null }));
    });

    it('lists zones, and binds the chosen one', async () => {
      m.selectCloudflareZone.mockResolvedValue({
        zone: { zoneId: 'zone1', zoneName: 'shop.example' },
        permissions: { dnsRead: true, dnsEdit: true },
      });
      renderCard();
      const select = await screen.findByLabelText('Cloudflare zone');
      expect(within(select).getByRole('option', { name: 'shop.example' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Use this zone' }));
      await waitFor(() => expect(m.selectCloudflareZone).toHaveBeenCalledWith('dom-1', 'zone1'));
      // fixes are not offered before a zone is bound
      expect(m.fetchCloudflareFixes).not.toHaveBeenCalled();
    });

    it('says plainly when edit access could not be confirmed, and not otherwise', async () => {
      m.fetchCloudflareDomainState
        .mockResolvedValueOnce(state({ zone: null }))
        .mockResolvedValue(state());
      m.selectCloudflareZone.mockResolvedValue({
        zone: { zoneId: 'zone1', zoneName: 'shop.example' },
        permissions: { dnsRead: true, dnsEdit: null },
      });
      renderCard();
      await screen.findByLabelText('Cloudflare zone');
      fireEvent.click(screen.getByRole('button', { name: 'Use this zone' }));
      expect(await screen.findByTestId('cloudflare-edit-unconfirmed')).toHaveTextContent(/confirmed when you apply your first change/);
    });

    it('shows no caveat when edit access was confirmed', async () => {
      m.fetchCloudflareDomainState
        .mockResolvedValueOnce(state({ zone: null }))
        .mockResolvedValue(state());
      m.selectCloudflareZone.mockResolvedValue({
        zone: { zoneId: 'zone1', zoneName: 'shop.example' },
        permissions: { dnsRead: true, dnsEdit: true },
      });
      renderCard();
      await screen.findByLabelText('Cloudflare zone');
      fireEvent.click(screen.getByRole('button', { name: 'Use this zone' }));
      await screen.findByTestId('cloudflare-fixes');
      expect(screen.queryByTestId('cloudflare-edit-unconfirmed')).toBeNull();
    });

    it('tells the user when no zone contains the domain', async () => {
      m.fetchCloudflareZones.mockResolvedValue({ accessibleZones: 3, selectedZoneId: null, zones: [] });
      renderCard();
      expect(await screen.findByRole('alert')).toHaveTextContent(/None of the 3 zone\(s\).*shop.example/);
      expect(screen.queryByRole('button', { name: 'Use this zone' })).toBeNull();
    });

    it('shows the reason when the token lacks DNS edit permission for the zone', async () => {
      m.selectCloudflareZone.mockRejectedValue(new ApiError(422, 'The token can only read DNS for this zone. Add Zone → DNS → Edit to apply fixes.'));
      renderCard();
      await screen.findByLabelText('Cloudflare zone');
      fireEvent.click(screen.getByRole('button', { name: 'Use this zone' }));
      expect(await screen.findByText(/can only read DNS/)).toBeInTheDocument();
    });

    it('warns when the token is broader than needed', async () => {
      m.fetchCloudflareZones.mockResolvedValue({
        accessibleZones: 4,
        selectedZoneId: null,
        zones: [{ id: 'zone1', name: 'shop.example', status: 'active' }],
      });
      renderCard();
      expect(await screen.findByText(/can access 4 zones/)).toBeInTheDocument();
    });
  });

  describe('applying a fix', () => {
    it('shows connection, zone and the available fixes with unavailable ones disabled', async () => {
      renderCard();
      expect(await screen.findByTestId('cloudflare-connection-status')).toHaveTextContent(/Connected.*cdef.*shop\.example/);
      const spf = await screen.findByTestId('cloudflare-fix-SPF_ADD_SERVICE');
      expect(within(spf).getByText('Recommended')).toBeInTheDocument();
      const dmarc = screen.getByTestId('cloudflare-fix-DMARC_USE_HOSTED');
      expect(within(dmarc).getByRole('button', { name: 'Preview changes' })).toBeDisabled();
      expect(within(dmarc).getByText(/Create the hosted DMARC record/)).toBeInTheDocument();
    });

    it('previews before/after and NEVER applies without the explicit confirmation', async () => {
      m.planCloudflareFix.mockResolvedValue(plan);
      renderCard();
      const box = await previewSpf();
      expect(m.planCloudflareFix).toHaveBeenCalledWith('dom-1', { action: 'SPF_ADD_SERVICE', service: 'google' });
      expect(within(box).getByText('− v=spf1 include:mailgun.org -all')).toBeInTheDocument();
      expect(within(box).getByText(/\+ v=spf1 include:mailgun.org include:_spf.google.com -all/)).toBeInTheDocument();
      const apply = within(box).getByRole('button', { name: 'Apply fix' });
      expect(apply).toBeDisabled();
      fireEvent.click(apply);
      expect(m.applyCloudflareFix).not.toHaveBeenCalled();
      fireEvent.click(within(box).getByRole('checkbox'));
      expect(apply).toBeEnabled();
    });

    it('sends the chosen service, applies once, shows Fixed, and starts a rescan with a link', async () => {
      m.planCloudflareFix.mockResolvedValue(plan);
      m.applyCloudflareFix.mockResolvedValue({
        id: 'chg-1',
        status: 'VERIFIED',
        applied: 1,
        changes: plan.changes,
        verification: { verified: true, unrelatedUnchanged: true, problems: [] },
      });
      renderCard();
      const row = await screen.findByTestId('cloudflare-fix-SPF_ADD_SERVICE');
      fireEvent.change(within(row).getByLabelText('Sending service'), { target: { value: 'mailgun' } });
      fireEvent.click(within(row).getByRole('button', { name: 'Preview changes' }));
      const box = await screen.findByTestId('cloudflare-plan');
      fireEvent.click(within(box).getByRole('checkbox'));
      fireEvent.click(within(box).getByRole('button', { name: 'Apply fix' }));
      const done = await screen.findByTestId('cloudflare-result');
      expect(within(done).getByTestId('cloudflare-status-pill')).toHaveTextContent('Fixed');
      expect(m.applyCloudflareFix).toHaveBeenCalledTimes(1);
      expect(m.applyCloudflareFix).toHaveBeenCalledWith('dom-1', { action: 'SPF_ADD_SERVICE', service: 'mailgun' });
      await waitFor(() => expect(rescanMock).toHaveBeenCalledWith('shop.example'));
      expect(await within(done).findByRole('link', { name: 'View scan results' })).toHaveAttribute('href', '/scans/scan-9');
      expect(screen.queryByTestId('cloudflare-plan')).toBeNull();
    });

    it('tells the user when public DNS has not caught up yet, without calling it a failure', async () => {
      m.planCloudflareFix.mockResolvedValue(plan);
      m.applyCloudflareFix.mockResolvedValue({
        id: 'chg-1',
        status: 'VERIFIED',
        applied: 1,
        changes: plan.changes,
        verification: { verified: true, unrelatedUnchanged: true, problems: [], publicDns: 'NOT_YET' },
      });
      renderCard();
      const box = await previewSpf();
      fireEvent.click(within(box).getByRole('checkbox'));
      fireEvent.click(within(box).getByRole('button', { name: 'Apply fix' }));
      const done = await screen.findByTestId('cloudflare-result');
      expect(within(done).getByTestId('cloudflare-status-pill')).toHaveTextContent('Fixed');
      expect(within(done).getByTestId('cloudflare-public-dns')).toHaveTextContent(/has not picked up the new value yet/);
    });

    it('reports Verification pending honestly, with the reasons', async () => {
      m.planCloudflareFix.mockResolvedValue(plan);
      m.applyCloudflareFix.mockResolvedValue({
        id: 'chg-1',
        status: 'VERIFICATION_PENDING',
        applied: 1,
        changes: plan.changes,
        verification: { verified: false, unrelatedUnchanged: true, problems: ['TXT shop.example: Cloudflare still shows the old value.'] },
        note: 'The result could not be confirmed. Check the record in Cloudflare.',
      });
      renderCard();
      const box = await previewSpf();
      fireEvent.click(within(box).getByRole('checkbox'));
      fireEvent.click(within(box).getByRole('button', { name: 'Apply fix' }));
      const done = await screen.findByTestId('cloudflare-result');
      expect(within(done).getByTestId('cloudflare-status-pill')).toHaveTextContent('Verification pending');
      expect(done).toHaveTextContent(/still shows the old value/);
      expect(done).not.toHaveTextContent(/Cloudflare now shows the new value/);
    });

    it('says Already fixed, and does not rescan, when nothing was changed', async () => {
      m.planCloudflareFix.mockResolvedValue(plan);
      m.applyCloudflareFix.mockResolvedValue({
        id: null,
        status: 'UNCHANGED',
        applied: 0,
        changes: plan.changes,
        verification: null,
      });
      renderCard();
      const box = await previewSpf();
      fireEvent.click(within(box).getByRole('checkbox'));
      fireEvent.click(within(box).getByRole('button', { name: 'Apply fix' }));
      expect(await screen.findByTestId('cloudflare-status-pill')).toHaveTextContent('Already fixed');
      expect(rescanMock).not.toHaveBeenCalled();
    });

    it('shows Failed with the server message when Cloudflare rejects the change', async () => {
      m.planCloudflareFix.mockResolvedValue(plan);
      m.applyCloudflareFix.mockRejectedValue(new ApiError(422, 'Cloudflare denied access. Check the token permissions (Zone → DNS → Edit) and that it covers this zone.'));
      renderCard();
      const box = await previewSpf();
      fireEvent.click(within(box).getByRole('checkbox'));
      fireEvent.click(within(box).getByRole('button', { name: 'Apply fix' }));
      const err = await screen.findByTestId('cloudflare-apply-error');
      expect(err).toHaveTextContent('Failed');
      expect(err).toHaveTextContent(/Cloudflare denied access/);
      expect(screen.queryByTestId('cloudflare-result')).toBeNull();
      expect(rescanMock).not.toHaveBeenCalled();
    });

    it('shows the 409 message when another change is already in progress', async () => {
      m.planCloudflareFix.mockResolvedValue(plan);
      m.applyCloudflareFix.mockRejectedValue(new ApiError(409, 'Another DNS change for this domain is already in progress.'));
      renderCard();
      const box = await previewSpf();
      fireEvent.click(within(box).getByRole('checkbox'));
      fireEvent.click(within(box).getByRole('button', { name: 'Apply fix' }));
      expect(await screen.findByTestId('cloudflare-apply-error')).toHaveTextContent(/already in progress/);
    });

    it('blocks apply for conflicts such as duplicate SPF records', async () => {
      m.planCloudflareFix.mockResolvedValue({
        zone: 'shop.example',
        blocked: 'This domain has more than one SPF record, which is invalid. Remove the extra record in Cloudflare yourself, then try again.',
        changes: [],
      });
      renderCard();
      const box = await previewSpf();
      expect(within(box).getByRole('alert')).toHaveTextContent(/more than one SPF record/);
      expect(within(box).queryByRole('button', { name: 'Apply fix' })).toBeNull();
      expect(m.applyCloudflareFix).not.toHaveBeenCalled();
    });

    it('offers no Apply when the preview is a no-op', async () => {
      m.planCloudflareFix.mockResolvedValue({
        zone: 'shop.example',
        blocked: null,
        changes: [{ op: 'noop', type: 'TXT', name: 'shop.example', before: 'v=spf1 include:_spf.google.com ~all', after: 'v=spf1 include:_spf.google.com ~all', reason: 'Already included.' }],
      });
      renderCard();
      const box = await previewSpf();
      expect(within(box).getByText('Nothing needs to change.')).toBeInTheDocument();
      expect(within(box).queryByRole('button', { name: 'Apply fix' })).toBeNull();
    });

    it('shows an error if the preview cannot be read from Cloudflare', async () => {
      m.planCloudflareFix.mockRejectedValue(new ApiError(504, 'Cloudflare did not respond in time.'));
      renderCard();
      const row = await screen.findByTestId('cloudflare-fix-SPF_ADD_SERVICE');
      fireEvent.click(within(row).getByRole('button', { name: 'Preview changes' }));
      expect(await screen.findByText('Cloudflare did not respond in time.')).toBeInTheDocument();
    });
  });

  describe('disconnecting', () => {
    it('asks for confirmation and only then disconnects', async () => {
      m.disconnectCloudflare.mockResolvedValue({ connected: false });
      renderCard();
      fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
      expect(m.disconnectCloudflare).not.toHaveBeenCalled();
      expect(await screen.findByText(/Your change history is kept|your change history is kept/i)).toBeInTheDocument();
      const dialogButtons = screen.getAllByRole('button', { name: 'Disconnect' });
      fireEvent.click(dialogButtons[dialogButtons.length - 1]);
      await waitFor(() => expect(m.disconnectCloudflare).toHaveBeenCalledWith('ws-1'));
    });
  });

  describe('history', () => {
    it('lists past changes with status, actor and before/after values', async () => {
      m.fetchCloudflareHistory.mockResolvedValue([
        {
          id: 'h1',
          action: 'SPF_ADD_SERVICE',
          service: 'google',
          zoneName: 'shop.example',
          status: 'VERIFIED',
          error: null,
          changes: plan.changes,
          appliedBy: 'owner@shop.example',
          viaProposal: false,
          createdAt: '2026-12-14T10:00:00Z',
          completedAt: '2026-12-14T10:00:02Z',
          verifiedAt: '2026-12-14T10:00:02Z',
        },
        {
          id: 'h2',
          action: 'DMARC_USE_HOSTED',
          service: null,
          zoneName: 'shop.example',
          status: 'FAILED',
          error: 'Cloudflare denied access.',
          changes: [{ op: 'create', type: 'CNAME', name: '_dmarc.shop.example', after: 'x.example' }],
          appliedBy: 'owner@shop.example',
          viaProposal: true,
          createdAt: '2026-12-13T10:00:00Z',
          completedAt: null,
          verifiedAt: null,
        },
      ]);
      renderCard();
      const hist = await screen.findByTestId('cloudflare-history');
      await waitFor(() => expect(within(hist).getAllByTestId('cloudflare-status-pill')).toHaveLength(2));
      expect(within(hist).getByText('− v=spf1 include:mailgun.org -all')).toBeInTheDocument();
      expect(hist).toHaveTextContent('Fixed');
      expect(hist).toHaveTextContent('Failed');
      expect(hist).toHaveTextContent('Cloudflare denied access.');
      expect(hist).toHaveTextContent('approved from a support proposal');
    });

    it('shows an empty state', async () => {
      renderCard();
      expect(await screen.findByText(/No changes have been applied through Cloudflare yet/)).toBeInTheDocument();
    });
  });
});

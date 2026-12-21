import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DmarcSetupStepper } from '@/features/dmarc/dmarc-setup-stepper';
import type { DmarcLiveStatus } from '@/features/domains/detail/types';
import * as proApi from '@/features/pro/api/pro.api';
import { apiRequest } from '@/lib/api/client';

jest.mock('@/lib/api/client', () => ({
  ...jest.requireActual('@/lib/api/client'),
  apiRequest: jest.fn(),
}));
jest.mock('@/features/pro/api/pro.api');
const api = apiRequest as jest.MockedFunction<typeof apiRequest>;
const pro = proApi as jest.Mocked<typeof proApi>;

const status = (over: Partial<DmarcLiveStatus> = {}): DmarcLiveStatus => ({
  state: 'NOT_PUBLISHED',
  currentPolicy: null,
  includesReportingAddress: false,
  reportingAddressExpected: true,
  reportsProcessed: 0,
  firstReportReceivedAt: null,
  lastReportReceivedAt: null,
  checkedAt: '2026-12-21T10:00:00Z',
  ...over,
});

const setupView = (detected = 'godaddy') => ({
  guidance: {
    detected,
    detectedLabel: detected,
    selected: detected,
    selectedLabel: detected,
    options: [{ id: detected, label: detected }, { id: 'generic', label: 'Other / not sure' }],
    steps: ['Open your domain settings.', 'Save the record, then come back and press "Check now".'],
  },
  recordType: 'TXT',
  host: '_dmarc.shop.example',
  reportingAddress: 'dmarc-abc@reports.example.net',
  currentRecord: null,
  newRecord: 'v=DMARC1; p=none; rua=mailto:dmarc-abc@reports.example.net',
  copyAllowed: true,
  instructions: 'x',
});

function mockApi(st: DmarcLiveStatus, setup = setupView(), setupError?: unknown) {
  api.mockImplementation((path: string) => {
    if (path.includes('/dmarc/status')) return Promise.resolve(st);
    if (path.includes('/dmarc/setup')) {
      return setupError ? Promise.reject(setupError) : Promise.resolve(setup);
    }
    return Promise.reject(new Error(`unexpected ${path}`));
  });
}

function renderStepper(over: Partial<React.ComponentProps<typeof DmarcSetupStepper>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DmarcSetupStepper domainId="dom-1" domainName="shop.example" canEdit isVerified {...over} />
    </QueryClientProvider>,
  );
}

const cfState = (over: Partial<proApi.CloudflareDomainState> = {}): proApi.CloudflareDomainState => ({
  configured: true, oauthAvailable: true, connected: true, tokenLast4: null, lastVerifiedAt: null,
  connectionId: null, connectionLabel: null, connections: [], domainName: 'shop.example',
  domainVerified: true, zone: { zoneId: 'z1', zoneName: 'shop.example', verifiedAt: '2026-12-01T00:00:00Z' },
  ...over,
});

beforeEach(() => {
  api.mockReset();
  pro.fetchCloudflareDomainState.mockReset();
  pro.fetchCloudflareDomainState.mockResolvedValue(cfState({ connected: false, zone: null }));
});

describe('DmarcSetupStepper', () => {
  it('explains why in plain English and offers provider steps when nothing is set up', async () => {
    mockApi(status());
    renderStepper();
    expect(await screen.findByText(/Stop scammers sending emails/)).toBeInTheDocument();
    expect(await screen.findByText(/Anyone can send an email that looks like it came from your shop/)).toBeInTheDocument();
    expect(screen.getByText('Open your domain settings.')).toBeInTheDocument();
    expect(screen.getByText('Email these steps to my developer')).toBeInTheDocument();
    expect(screen.getByText('Have us do it for you').closest('a')).toHaveAttribute(
      'href',
      '/dashboard/orders/new?domainId=dom-1',
    );
    expect(screen.getByText('Show technical details').closest('details')).not.toHaveAttribute('open');
  });

  it('does not offer Done for You for an unconfirmed domain', async () => {
    mockApi(status());
    renderStepper({ isVerified: false });
    await screen.findByText('Open your domain settings.');
    expect(screen.queryByText('Have us do it for you')).toBeNull();
  });

  it('says what is still missing after Check now when the record is not found', async () => {
    mockApi(status());
    renderStepper();
    fireEvent.click(await screen.findByRole('button', { name: 'Check now' }));
    expect(await screen.findByText('We can’t see it yet.')).toBeInTheDocument();
    expect(api.mock.calls.filter(([p]) => String(p).includes('/dmarc/status')).length).toBe(2);
  });

  it('asks for the updated value when a record exists without our address', async () => {
    mockApi(status({ state: 'PUBLISHED_NO_REPORTING_ADDRESS', currentPolicy: 'none' }));
    renderStepper();
    expect(await screen.findByText(/you already have this turned on, but we’re not receiving/i)).toBeInTheDocument();
  });

  it('never claims "not set up" when the DNS lookup failed', async () => {
    mockApi(status({ state: 'CHECK_FAILED' }));
    renderStepper();
    expect(await screen.findByText(/couldn’t read your domain’s settings just now/)).toBeInTheDocument();
  });

  it('shows a calm waiting state once it is on but no summaries have arrived', async () => {
    mockApi(status({ state: 'ACTIVE', currentPolicy: 'none', includesReportingAddress: true }));
    renderStepper();
    expect(await screen.findByText('Fake-email protection is on')).toBeInTheDocument();
    expect(screen.getByText(/Right now: Watching only/)).toBeInTheDocument();
    expect(screen.getByText(/within 1 to 3 days/)).toBeInTheDocument();
  });

  it('reports how many summaries have arrived, and points free workspaces to Protect', async () => {
    mockApi(status({ state: 'ACTIVE', currentPolicy: 'quarantine', reportsProcessed: 3, lastReportReceivedAt: '2026-12-09T00:00:00Z' }));
    renderStepper();
    expect(await screen.findByText(/3 daily summaries received so far/)).toBeInTheDocument();
    expect(screen.getByText(/Right now: Suspicious mail goes to spam/)).toBeInTheDocument();
  });

  it('points workspaces without automatic receiving to Protect or manual upload', async () => {
    mockApi(status({ state: 'ACTIVE', currentPolicy: 'none', reportingAddressExpected: false }));
    renderStepper();
    expect(await screen.findByText(/you’ll need Protect/)).toBeInTheDocument();
  });

  it('points a Cloudflare domain that is not connected to the connect page', async () => {
    mockApi(status(), setupView('cloudflare'));
    renderStepper();
    expect(await screen.findByText(/Connect Cloudflare and we’ll add this for you/)).toHaveAttribute(
      'href',
      '/dashboard/cloudflare',
    );
  });

  it('previews, asks for approval, then applies watch-only through Cloudflare', async () => {
    mockApi(status(), setupView('cloudflare'));
    pro.fetchCloudflareDomainState.mockResolvedValue(cfState());
    pro.planCloudflareFix.mockResolvedValue({
      zone: 'shop.example', blocked: null,
      changes: [{ op: 'create', type: 'TXT', name: '_dmarc.shop.example', after: 'v=DMARC1; p=none' }],
    });
    pro.applyCloudflareFix.mockResolvedValue({} as proApi.CloudflareApplyResult);
    renderStepper();
    fireEvent.click(await screen.findByRole('button', { name: 'Show me the change' }));
    const apply = await screen.findByRole('button', { name: 'Turn it on' });
    expect(pro.planCloudflareFix).toHaveBeenCalledWith('dom-1', { action: 'DMARC_SET_POLICY', policy: 'none' });
    expect(apply).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(apply);
    await waitFor(() =>
      expect(pro.applyCloudflareFix).toHaveBeenCalledWith('dom-1', { action: 'DMARC_SET_POLICY', policy: 'none' }),
    );
    expect(await screen.findByText(/Saved\. It can take up to a few hours/)).toBeInTheDocument();
  });

  it('never offers one-click when it could weaken an existing blocking policy', async () => {
    mockApi(status({ state: 'PUBLISHED_NO_REPORTING_ADDRESS', currentPolicy: 'reject' }), setupView('cloudflare'));
    pro.fetchCloudflareDomainState.mockResolvedValue(cfState());
    renderStepper();
    await screen.findByText('Open your domain settings.');
    expect(screen.queryByRole('button', { name: 'Show me the change' })).toBeNull();
  });

  it('does not offer one-click to viewers and explains who can set it up', async () => {
    const { ApiError } = jest.requireActual('@/lib/api/client');
    mockApi(status(), setupView(), new ApiError(403, 'forbidden'));
    renderStepper({ canEdit: false });
    expect(await screen.findByText(/available to workspace members who can edit domains/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show me the change' })).toBeNull();
  });
});

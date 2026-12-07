import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DmarcReportsPage from '@/app/(dashboard)/dashboard/dmarc/page';

const mockApiRequest = jest.fn<
  Promise<unknown>,
  [string, { method?: string; body?: unknown }?]
>();
const mockFetchDmarcSetup = jest.fn<Promise<unknown>, [string, string]>();
const mockRotateDmarcSetup = jest.fn<Promise<unknown>, [string, string]>();
const mockFetchDmarcSources = jest.fn<
  Promise<unknown>,
  [string, string, number, number?]
>();
const mockFetchDmarcReports = jest.fn<
  Promise<unknown>,
  [string, string, number, number?]
>();

jest.mock('@/components/layout/dashboard-shell', () => ({
  DashboardShell: ({
    children,
  }: {
    children: (context: {
      user: { id: string };
      activeOrgId: string;
    }) => React.ReactNode;
  }) =>
    children({
      user: { id: 'user-1' },
      activeOrgId: 'org-1',
    }),
}));

jest.mock('@/lib/api/client', () => ({
  apiRequest: (
    path: string,
    options?: { method?: string; body?: unknown },
  ) => mockApiRequest(path, options),
}));

jest.mock('@/features/protection/api/protection.api', () => ({
  fetchDmarcSetup: (orgId: string, domainId: string) =>
    mockFetchDmarcSetup(orgId, domainId),
  rotateDmarcSetup: (orgId: string, domainId: string) =>
    mockRotateDmarcSetup(orgId, domainId),
  fetchDmarcSources: (
    orgId: string,
    domainId: string,
    page: number,
    limit?: number,
  ) => mockFetchDmarcSources(orgId, domainId, page, limit),
  fetchDmarcReports: (
    orgId: string,
    domainId: string,
    page: number,
    limit?: number,
  ) => mockFetchDmarcReports(orgId, domainId, page, limit),
}));

const setup = {
  domainId: 'domain-1',
  domain: 'shop.example',
  isVerified: true,
  ruaAddress: 'dmarc+shop@reports.example',
  ruaValue: 'mailto:dmarc+shop@reports.example',
  suggestedDmarcRecord:
    'v=DMARC1; p=none; rua=mailto:dmarc+shop@reports.example',
  rotatedAt: null,
  inboundConfigured: true,
  inboundProvider: 'webhook',
  operationalStatus: 'OPERATIONAL' as const,
  statusNote: 'Reports are ready to be received.',
};

const summary = {
  domain: 'shop.example',
  reportCount: 0,
  totalMessages: 0,
  alignedMessages: 0,
  failedMessages: 0,
  alignmentRatePercent: null,
  dispositions: { NONE: 0, QUARANTINE: 0, REJECT: 0 },
  sources: {
    items: [],
    total: 0,
    page: 1,
    limit: 20,
  },
  limitation: 'Summary covers the last 90 days.',
};

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <DmarcReportsPage />
    </QueryClientProvider>,
  );
}

describe('DMARC reports page', () => {
  beforeEach(() => {
    mockApiRequest.mockReset();
    mockFetchDmarcSetup.mockReset();
    mockRotateDmarcSetup.mockReset();
    mockFetchDmarcSources.mockReset();
    mockFetchDmarcReports.mockReset();

    mockApiRequest.mockImplementation(async (path) => {
      if (path.includes('/domains?page=1')) {
        return {
          items: [{ id: 'domain-1', name: 'shop.example', isVerified: true }],
          total: 1,
          page: 1,
          limit: 100,
        };
      }
      if (path.includes('/dmarc/summary')) return summary;
      if (path.includes('/dmarc/ingest')) {
        return { reportId: 'report-1', recordCount: 1 };
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    mockFetchDmarcSetup.mockResolvedValue(setup);
    mockFetchDmarcSources.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });
    mockFetchDmarcReports.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 10,
    });
    mockRotateDmarcSetup.mockResolvedValue(setup);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('shows a domain loading error with a retry instead of an empty-domain state', async () => {
    mockApiRequest.mockRejectedValueOnce(new Error('Domain request failed'));

    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Domain request failed',
    );
    expect(screen.queryByText(/No DNS-verified domains yet/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry domains' })).toBeVisible();
  });

  it('shows a setup error and retries the setup request', async () => {
    mockFetchDmarcSetup
      .mockRejectedValueOnce(new Error('Setup unavailable'))
      .mockResolvedValueOnce(setup);

    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Setup unavailable',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry setup' }));
    expect(
      await screen.findByText('Reports are ready to be received.'),
    ).toBeVisible();
  });

  it('keeps rotation errors with setup and allows an explicit retry', async () => {
    mockRotateDmarcSetup
      .mockRejectedValueOnce(new Error('Rotation forbidden'))
      .mockResolvedValueOnce(setup);
    jest.spyOn(window, 'confirm').mockReturnValue(true);

    renderPage();
    await screen.findByText('Reports are ready to be received.');
    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Rotation forbidden',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry rotation' }));
    await waitFor(() => {
      expect(mockRotateDmarcSetup).toHaveBeenCalledTimes(2);
    });
  });

  it('shows a reports request error instead of claiming there are no reports and retries it', async () => {
    mockFetchDmarcReports
      .mockRejectedValueOnce(new Error('Reports unavailable'))
      .mockResolvedValueOnce({
        items: [],
        total: 0,
        page: 1,
        limit: 10,
      });

    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Reports unavailable',
    );
    expect(screen.queryByText('No DMARC reports persisted yet.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry reports' }));
    expect(
      await screen.findByText('No DMARC reports persisted yet.'),
    ).toBeVisible();
  });

  it('reports source errors instead of showing the summary fallback as current source data', async () => {
    mockFetchDmarcSources.mockRejectedValueOnce(
      new Error('Sources unavailable'),
    );
    mockApiRequest.mockImplementation(async (path) => {
      if (path.includes('/domains?page=1')) {
        return {
          items: [{ id: 'domain-1', name: 'shop.example', isVerified: true }],
          total: 1,
          page: 1,
          limit: 100,
        };
      }
      if (path.includes('/dmarc/summary')) {
        return {
          ...summary,
          sources: {
            ...summary.sources,
            items: [
              {
                sourceIp: '203.0.113.10',
                count: 12,
                unalignedCount: 2,
                requiresInvestigation: true,
              },
            ],
            total: 1,
          },
        };
      }
      throw new Error(`Unexpected request: ${path}`);
    });

    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sources unavailable',
    );
    expect(screen.queryByText('203.0.113.10')).toBeNull();
  });

  it('resets both report and source pagination when changing domains', async () => {
    mockApiRequest.mockImplementation(async (path) => {
      if (path.includes('/domains?page=1')) {
        return {
          items: [
            { id: 'domain-1', name: 'shop.example', isVerified: true },
            { id: 'domain-2', name: 'store.example', isVerified: true },
          ],
          total: 2,
          page: 1,
          limit: 100,
        };
      }
      if (path.includes('/dmarc/summary')) {
        return { ...summary, sources: { ...summary.sources, total: 25 } };
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    mockFetchDmarcSources.mockImplementation(
      async (_orgId, _domainId, page, limit = 20) => ({
        items: [],
        total: 25,
        page,
        limit,
      }),
    );

    renderPage();
    await screen.findByText(/Page 1 of 2/);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText(/Page 2 of 2/);

    fireEvent.change(screen.getByLabelText('Select verified domain'), {
      target: { value: 'domain-2' },
    });

    await waitFor(() => {
      expect(mockFetchDmarcSources).toHaveBeenCalledWith(
        'org-1',
        'domain-2',
        1,
        20,
      );
    });
    expect(mockFetchDmarcReports).toHaveBeenCalledWith(
      'org-1',
      'domain-2',
      1,
      10,
    );
  });

  it('posts the selected report and reports a successful ingestion', async () => {
    renderPage();
    await screen.findByText('Reports Ingested');

    const fileInput = screen.getByLabelText('Choose Report File');
    const reportFile = new File(['<feedback/>'], 'report.xml');
    Object.defineProperty(reportFile, 'arrayBuffer', {
      value: async () =>
        new Uint8Array([
          60, 102, 101, 101, 100, 98, 97, 99, 107, 47, 62,
        ]).buffer,
    });
    fireEvent.change(fileInput, {
      target: { files: [reportFile] },
    });
    expect(
      await screen.findByText('Ingested report report-1 (1 messages).'),
    ).toBeVisible();
    expect(mockApiRequest).toHaveBeenCalledWith(
      '/organisations/org-1/domains/domain-1/dmarc/ingest',
      {
        method: 'POST',
        body: {
          contentBase64: btoa('<feedback/>'),
          isGzip: false,
          filename: 'report.xml',
        },
      },
    );
  });

  it('blocks reports larger than 5 MB before sending a request', async () => {
    renderPage();
    await screen.findByText('Reports Ingested');

    const fileInput = screen.getByLabelText('Choose Report File');
    fireEvent.change(fileInput, {
      target: {
        files: [
          new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'large-report.xml'),
        ],
      },
    });

    expect(
      await screen.findByText('DMARC report file exceeds the 5 MB upload limit.'),
    ).toBeVisible();
    await waitFor(() => {
      expect(mockApiRequest).not.toHaveBeenCalledWith(
        expect.stringContaining('/dmarc/ingest'),
        expect.anything(),
      );
    });
  });
});

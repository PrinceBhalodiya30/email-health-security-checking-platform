import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DomainScanForm } from '@/features/scanner/components/domain-scan-form';
import { domainScanSchema } from '@/lib/validations/scan';
import { getScanToken } from '@/lib/auth/scan-token-store';

const pushMock = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: pushMock,
    replace: jest.fn(),
  }),
}));

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

describe('DomainScanForm', () => {
  beforeEach(() => {
    pushMock.mockReset();
    window.sessionStorage.clear();
    global.fetch = jest.fn();
  });

  it('normalises a pasted URL to the bare domain', () => {
    const parsed = domainScanSchema.parse({
      domain: 'https://Example.COM/shop?x=1',
    });
    expect(parsed.domain).toBe('example.com');
  });

  it('supports a second form with a distinct input id and no quick-domain suggestions', () => {
    renderWithQuery(
      <>
        <DomainScanForm />
        <DomainScanForm
          inputId="footer-store-domain-input"
          showQuickDomains={false}
        />
      </>,
    );

    const domainInputs = screen.getAllByLabelText('Store domain');
    expect(domainInputs).toHaveLength(2);
    expect(domainInputs[1]).toHaveAttribute('id', 'footer-store-domain-input');
    expect(screen.getAllByRole('button', { name: /shopify\.com/i })).toHaveLength(1);
  });

  it('submits a valid domain, stores capability token in sessionStorage, and navigates to progress page', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        scanId: 'scan-123',
        domain: 'shopify.com',
        status: 'QUEUED',
        accessToken: 'tok_secret_abc',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        createdAt: new Date().toISOString(),
      }),
    });

    renderWithQuery(<DomainScanForm />);

    fireEvent.click(screen.getByRole('button', { name: /shopify\.com/i }));
    fireEvent.click(screen.getByRole('button', { name: /Scan Domain/i }));

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith('/scans/scan-123');
    });

    expect(getScanToken('scan-123')).toBe('tok_secret_abc');
  });
});

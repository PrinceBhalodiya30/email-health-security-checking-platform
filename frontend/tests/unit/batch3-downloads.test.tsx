import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DownloadButton } from '@/features/reports/components/download-button';
import { apiDownload, parseDownloadFileName } from '@/lib/api/client';

describe('parseDownloadFileName', () => {
  it('reads a quoted filename', () => {
    expect(parseDownloadFileName('attachment; filename="report-example.com.pdf"', 'x.pdf')).toBe(
      'report-example.com.pdf',
    );
  });
  it('falls back when missing or path-like', () => {
    expect(parseDownloadFileName(null, 'fallback.pdf')).toBe('fallback.pdf');
    expect(parseDownloadFileName('attachment; filename="../evil.pdf"', 'fallback.pdf')).toBe(
      'fallback.pdf',
    );
  });
});

function mockResponse(status: number, opts: { json?: unknown; headers?: Record<string, string> } = {}) {
  const headers = opts.headers ?? {};
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name] ?? null },
    blob: async () => new Blob(['%PDF-1.7']),
    json: async () => opts.json ?? {},
  };
}

describe('apiDownload and DownloadButton', () => {
  const originalFetch = global.fetch;
  const createObjectURL = jest.fn(() => 'blob:mock');
  const revokeObjectURL = jest.fn();

  beforeEach(() => {
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('sends credentials and the scan token, then triggers a file download', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      mockResponse(200, {
        headers: { 'Content-Disposition': 'attachment; filename="report-a.pdf"' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    await apiDownload('/public/scans/abc/report.pdf', 'fallback.pdf', { scanToken: 'tok' });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/public/scans/abc/report.pdf');
    expect(init.credentials).toBe('include');
    expect((init.headers as Record<string, string>)['X-Scan-Token']).toBe('tok');
    expect(createObjectURL).toHaveBeenCalled();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
  });

  it('rejects with the API message on a non-OK response', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      mockResponse(429, { json: { message: 'Too many PDF downloads.' } }),
    ) as unknown as typeof fetch;
    await expect(apiDownload('/scans/1/report.pdf', 'x.pdf')).rejects.toThrow(
      'Too many PDF downloads.',
    );
  });

  it('shows an inline error when the download fails', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      mockResponse(409, { json: { message: 'The report is not ready until the scan finishes.' } }),
    ) as unknown as typeof fetch;
    render(<DownloadButton path="/scans/1/report.pdf" fallbackFileName="x.pdf" label="Download PDF" />);
    fireEvent.click(screen.getByRole('button', { name: /download pdf/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not ready');
    await waitFor(() => expect(screen.getByRole('button')).not.toBeDisabled());
  });
});

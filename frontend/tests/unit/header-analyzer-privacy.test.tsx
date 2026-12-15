import { fireEvent, render, screen } from '@testing-library/react';
import { HeaderAnalyzer } from '@/features/tools/header-analyzer/header-analyzer';

const SECRET = 'TOPSECRET-MARKER-9f3a';
const HEADERS = [
  `Subject: ${SECRET}`,
  'Authentication-Results: mx.example; spf=pass smtp.mailfrom=shop.example; dmarc=pass header.from=shop.example',
  'Received: from a by b; Tue, 1 Jan 2030 10:00:00 +0000',
  'From: a@shop.example',
].join('\n');

describe('Email header analyser privacy', () => {
  it('makes no network requests, storage writes or console output while analysing', async () => {
    const fetchSpy = jest.fn();
    const beacon = jest.fn();
    const xhrOpen = jest.spyOn(XMLHttpRequest.prototype, 'open');
    const ws = jest.fn();
    (global as unknown as { fetch: unknown }).fetch = fetchSpy;
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
    (global as unknown as { WebSocket: unknown }).WebSocket = ws;
    const setItem = jest.spyOn(Storage.prototype, 'setItem');
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => undefined));

    render(<HeaderAnalyzer />);
    fireEvent.change(screen.getByLabelText(/raw email headers/i), { target: { value: HEADERS } });
    fireEvent.click(screen.getByRole('button', { name: /analyse headers/i }));

    expect(await screen.findByTestId('header-results')).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(beacon).not.toHaveBeenCalled();
    expect(xhrOpen).not.toHaveBeenCalled();
    expect(ws).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).toBe('');
    expect(window.location.href).not.toContain(SECRET);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it('labels results as reported and not verified, and Clear drops the input', async () => {
    render(<HeaderAnalyzer />);
    fireEvent.change(screen.getByLabelText(/raw email headers/i), { target: { value: HEADERS } });
    fireEvent.click(screen.getByRole('button', { name: /analyse headers/i }));
    expect(await screen.findByText(/Reported results, not verified results/i)).toBeInTheDocument();
    expect(screen.getAllByText('Reported').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /clear/i }));
    expect((screen.getByLabelText(/raw email headers/i) as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByTestId('header-results')).not.toBeInTheDocument();
  });

  it('shows warnings for non-header input without crashing', async () => {
    render(<HeaderAnalyzer />);
    fireEvent.change(screen.getByLabelText(/raw email headers/i), { target: { value: 'hello world' } });
    fireEvent.click(screen.getByRole('button', { name: /analyse headers/i }));
    expect(await screen.findByTestId('header-warnings')).toHaveTextContent(/No email headers were found/i);
  });
});

describe('Copy report', () => {
  it('handles a blocked clipboard without an unhandled rejection', async () => {
    const writeText = jest.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<HeaderAnalyzer />);
    fireEvent.change(screen.getByLabelText(/raw email headers/i), { target: { value: HEADERS } });
    fireEvent.click(screen.getByRole('button', { name: /analyse headers/i }));
    fireEvent.click(await screen.findByRole('button', { name: /copy report/i }));
    expect(await screen.findByText(/Copy was blocked/i)).toBeInTheDocument();
  });
});

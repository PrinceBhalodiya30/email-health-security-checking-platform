import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import AdminOverviewPage from '@/app/(admin)/admin/page';
import { apiRequest } from '@/lib/api/client';

jest.mock('@/lib/api/client', () => ({ apiRequest: jest.fn() }));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const request = apiRequest as jest.Mock;

const scans = [
  {
    scanId: 's1',
    domain: 'a-very-long-subdomain.example-shop-name.co.uk',
    status: 'COMPLETE',
    scoreTotal: 84,
    grade: 'B',
    ownerEmail: 'someone.with.a.long.address@example-company.com',
    createdAt: '2026-12-14T04:50:05Z',
  },
  {
    scanId: 's2',
    domain: 'failed.example',
    status: 'FAILED',
    scoreTotal: null,
    grade: null,
    ownerEmail: null,
    createdAt: '2026-12-14T03:00:00Z',
  },
];

function renderPage(scanItems: unknown[] | Error) {
  request.mockReset();
  request.mockImplementation((path: string) => {
    if (path.startsWith('/admin/scans')) {
      return scanItems instanceof Error
        ? Promise.reject(scanItems)
        : Promise.resolve({ items: scanItems });
    }
    if (path.startsWith('/admin/audit-logs')) return Promise.resolve({ items: [] });
    return Promise.resolve({});
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AdminOverviewPage />
    </QueryClientProvider>,
  );
}

async function findScansTable(): Promise<HTMLElement> {
  const table = await screen.findByRole('table', { name: /most recent domain scans/i });
  await within(table).findByText('failed.example');
  return table;
}

describe('Admin overview: Latest Domain Scans', () => {
  it('renders an accessible table with column headers for desktop', async () => {
    renderPage(scans);
    const table = await findScansTable();
    for (const header of ['Domain', 'Owner', 'Scanned', 'Score', 'Status']) {
      expect(within(table).getByRole('columnheader', { name: header })).toBeTruthy();
    }
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3); // header + 2 scans
    expect(within(rows[1]).getByText('a-very-long-subdomain.example-shop-name.co.uk')).toBeTruthy();
    expect(within(rows[1]).getByText('84')).toBeTruthy();
    expect(within(rows[1]).getByText('(B)')).toBeTruthy();
  });

  it('gives long values a title so truncated text stays readable', async () => {
    renderPage(scans);
    const table = await findScansTable();
    expect(
      within(table).getByTitle('someone.with.a.long.address@example-company.com'),
    ).toBeTruthy();
    expect(within(table).getByTitle('a-very-long-subdomain.example-shop-name.co.uk')).toBeTruthy();
  });

  it('shows Anonymous and a dash when there is no owner or score', async () => {
    renderPage(scans);
    const table = await findScansTable();
    const failedRow = within(table).getByText('failed.example').closest('tr') as HTMLElement;
    expect(within(failedRow).getByText('Anonymous')).toBeTruthy();
    expect(within(failedRow).getByText('—')).toBeTruthy();
  });

  it('keeps the empty and error states', async () => {
    renderPage([]);
    expect(await screen.findByText('No scans recorded yet')).toBeTruthy();
    const table = screen.getByRole('table', { name: /most recent domain scans/i });
    expect(within(table).queryByText('failed.example')).toBeNull();
  });

  it('shows the error message instead of scan rows when loading fails', async () => {
    renderPage(new Error('boom'));
    expect(await screen.findByText('boom')).toBeTruthy();
    const table = screen.getByRole('table', { name: /most recent domain scans/i });
    expect(within(table).queryAllByRole('row')).toHaveLength(2); // header + error row
  });
});

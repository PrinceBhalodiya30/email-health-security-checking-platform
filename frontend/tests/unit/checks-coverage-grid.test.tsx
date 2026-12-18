import { fireEvent, render, screen, within } from '@testing-library/react';
import { ChecksCoverageGrid } from '@/features/marketing/components/checks-coverage-grid';

describe('ChecksCoverageGrid', () => {
  it('highlights email essentials before the additional domain checks', () => {
    render(<ChecksCoverageGrid />);

    // Additional checks are collapsed by default; the essentials show first.
    expect(
      screen.queryByRole('region', { name: 'Additional domain checks' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /see all \d+ checks/i }));

    const essentials = screen.getByRole('region', {
      name: 'Email essentials',
    });
    const additional = screen.getByRole('region', {
      name: 'Additional domain checks',
    });

    expect(within(essentials).getByText('MX Records')).toBeInTheDocument();
    expect(within(essentials).getByText('SPF Policy')).toBeInTheDocument();
    expect(within(essentials).getByText('DKIM Keys')).toBeInTheDocument();
    expect(within(essentials).getByText('DMARC Policy')).toBeInTheDocument();
    expect(
      within(additional).getByText('Domain Expiry'),
    ).toBeInTheDocument();
  });

  it('keeps category filtering available without the all-checks grouping', () => {
    render(<ChecksCoverageGrid />);

    fireEvent.click(screen.getByRole('tab', { name: 'Delivery (4)' }));

    expect(screen.queryByText('Email essentials')).not.toBeInTheDocument();
    expect(screen.getByText('MX Records')).toBeInTheDocument();
    expect(screen.queryByText('SPF Policy')).not.toBeInTheDocument();
  });
});

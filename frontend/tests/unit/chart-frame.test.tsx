import { render, screen, within } from '@testing-library/react';
import { ChartFrame } from '@/components/ui/chart-frame';

describe('ChartFrame', () => {
  it('exposes the chart data as an accessible table next to the visual chart', () => {
    render(
      <ChartFrame
        caption="Daily volume"
        columns={['Date', 'Pass', 'Fail']}
        rows={[
          ['2026-12-01', 10, 2],
          ['2026-12-02', 8, 0],
        ]}
      >
        <svg data-testid="chart" />
      </ChartFrame>,
    );
    expect(screen.getByTestId('chart')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Daily volume' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Date', 'Pass', 'Fail']);
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByText('2026-12-02')).toBeInTheDocument();
  });
});

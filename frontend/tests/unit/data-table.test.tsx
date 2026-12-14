import { fireEvent, render, screen, within } from '@testing-library/react';
import { DataTable, type DataTableColumn, type SortState } from '@/components/ui/data-table';

interface Row {
  id: string;
  name: string;
  count: number | null;
}

const columns: DataTableColumn<Row>[] = [
  { id: 'name', header: 'Name', sortable: true, sortValue: (r) => r.name, cell: (r) => r.name },
  { id: 'count', header: 'Count', sortable: true, align: 'right', sortValue: (r) => r.count, cell: (r) => String(r.count ?? '—') },
  { id: 'static', header: 'Static', cell: () => 'x' },
];

const rows: Row[] = [
  { id: '1', name: 'beta', count: 5 },
  { id: '2', name: 'alpha', count: null },
  { id: '3', name: 'gamma', count: 10 },
];

function names(): string[] {
  return screen
    .getAllByRole('row')
    .slice(1)
    .map((r) => within(r).getAllByRole('cell')[0].textContent ?? '');
}

describe('DataTable', () => {
  it('renders an accessible caption, column headers and rows', () => {
    render(<DataTable caption="Things" columns={columns} rows={rows} getRowKey={(r) => r.id} />);
    expect(screen.getByRole('table', { name: 'Things' })).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader')).toHaveLength(3);
    expect(names()).toEqual(['beta', 'alpha', 'gamma']);
  });

  it('sorts client-side asc, desc, then back to original, with aria-sort', () => {
    render(<DataTable caption="Things" columns={columns} rows={rows} getRowKey={(r) => r.id} />);
    const header = screen.getByRole('columnheader', { name: /name/i });
    const button = within(header).getByRole('button');

    expect(header).toHaveAttribute('aria-sort', 'none');
    fireEvent.click(button);
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    expect(names()).toEqual(['alpha', 'beta', 'gamma']);
    fireEvent.click(button);
    expect(header).toHaveAttribute('aria-sort', 'descending');
    expect(names()).toEqual(['gamma', 'beta', 'alpha']);
    fireEvent.click(button);
    expect(header).toHaveAttribute('aria-sort', 'none');
    expect(names()).toEqual(['beta', 'alpha', 'gamma']);
  });

  it('keeps null values last in both directions', () => {
    render(<DataTable caption="Things" columns={columns} rows={rows} getRowKey={(r) => r.id} />);
    const button = within(screen.getByRole('columnheader', { name: /count/i })).getByRole('button');
    fireEvent.click(button);
    expect(names()).toEqual(['beta', 'gamma', 'alpha']);
    fireEvent.click(button);
    expect(names()).toEqual(['gamma', 'beta', 'alpha']);
  });

  it('does not render a sort button for non-sortable columns', () => {
    render(<DataTable caption="Things" columns={columns} rows={rows} getRowKey={(r) => r.id} />);
    const header = screen.getByRole('columnheader', { name: 'Static' });
    expect(within(header).queryByRole('button')).toBeNull();
    expect(header).not.toHaveAttribute('aria-sort');
  });

  it('delegates sorting to the caller when onSortChange is provided and leaves row order alone', () => {
    const onSortChange = jest.fn();
    const sort: SortState = { id: 'name', direction: 'asc' };
    render(
      <DataTable caption="Things" columns={columns} rows={rows} getRowKey={(r) => r.id} sort={sort} onSortChange={onSortChange} />,
    );
    expect(names()).toEqual(['beta', 'alpha', 'gamma']); // server already sorted; not re-sorted here
    fireEvent.click(within(screen.getByRole('columnheader', { name: /name/i })).getByRole('button'));
    expect(onSortChange).toHaveBeenCalledWith({ id: 'name', direction: 'desc' });
  });

  it('shows a loading status instead of rows', () => {
    render(<DataTable caption="Things" columns={columns} rows={rows} getRowKey={(r) => r.id} isLoading loadingLabel="Loading things" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading things');
    expect(screen.queryByText('beta')).toBeNull();
  });

  it('shows an error with a working retry action', () => {
    const onRetry = jest.fn();
    render(<DataTable caption="Things" columns={columns} rows={[]} getRowKey={(r) => r.id} error="Could not load" onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('shows an empty state when there are no rows', () => {
    render(<DataTable caption="Things" columns={columns} rows={[]} getRowKey={(r) => r.id} emptyTitle="No things" emptyDescription="Add one" />);
    expect(screen.getByRole('heading', { name: 'No things' })).toBeInTheDocument();
  });

  it('renders expanded detail only for the expanded row', () => {
    render(
      <DataTable
        caption="Things"
        columns={columns}
        rows={rows}
        getRowKey={(r) => r.id}
        expandedRowId="2"
        renderExpanded={(r) => <p>detail for {r.name}</p>}
      />,
    );
    expect(screen.getByText('detail for alpha')).toBeInTheDocument();
    expect(screen.queryByText('detail for beta')).toBeNull();
    expect(document.getElementById('2-detail')).not.toBeNull();
  });
});

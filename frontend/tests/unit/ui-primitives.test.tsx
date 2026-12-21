import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/field';
import { Breadcrumbs, PageHeader } from '@/components/ui/page-header';
import { Tabs } from '@/components/ui/tabs';
import { ToastProvider, useToast } from '@/components/ui/toast';
import { OnboardingChecklist } from '@/features/domains/onboarding-checklist';
import { FreeVsAccount } from '@/features/marketing/components/free-vs-account';
import { isNavActive } from '@/components/layout/nav-list';

function TabsHarness() {
  const [value, setValue] = useState('a');
  return (
    <Tabs
      idPrefix="t"
      label="Sections"
      value={value}
      onChange={setValue}
      items={[
        { key: 'a', label: 'A' },
        { key: 'b', label: 'B' },
        { key: 'c', label: 'C' },
      ]}
    />
  );
}

describe('Tabs', () => {
  it('moves selection and focus with arrow keys, Home and End', () => {
    render(<TabsHarness />);
    const [a, b, c] = screen.getAllByRole('tab');
    expect(a).toHaveAttribute('aria-selected', 'true');
    expect(b).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(a, { key: 'ArrowRight' });
    expect(b).toHaveAttribute('aria-selected', 'true');
    expect(b).toHaveFocus();

    fireEvent.keyDown(b, { key: 'End' });
    expect(c).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(c, { key: 'ArrowRight' });
    expect(a).toHaveAttribute('aria-selected', 'true');
  });

  it('links tabs to panels by id', () => {
    render(<TabsHarness />);
    expect(screen.getAllByRole('tab')[0]).toHaveAttribute('aria-controls', 't-panel-a');
    expect(screen.getAllByRole('tab')[0]).toHaveAttribute('id', 't-tab-a');
  });
});

describe('Field', () => {
  it('wires label, hint and error to the control', () => {
    render(
      <Field label="Domain" hint="Without https://" error="Enter a valid domain">
        <Input />
      </Field>,
    );
    const input = screen.getByLabelText('Domain');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const describedBy = input.getAttribute('aria-describedby') ?? '';
    expect(describedBy.split(' ')).toHaveLength(2);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid domain');
    expect(screen.getByText('Without https://')).toBeInTheDocument();
  });

  it('omits invalid state when there is no error', () => {
    render(
      <Field label="Name">
        <Input />
      </Field>,
    );
    expect(screen.getByLabelText('Name')).not.toHaveAttribute('aria-invalid');
  });
});

describe('Dialog', () => {
  it('renders an accessible modal and closes on Escape', () => {
    const onClose = jest.fn();
    render(
      <Dialog open onClose={onClose} title="Confirm" description="Are you sure?">
        <button type="button">Inside</button>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Confirm' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription('Are you sure?');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('renders nothing when closed', () => {
    render(
      <Dialog open={false} onClose={() => undefined} title="Hidden">
        x
      </Dialog>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Button', () => {
  it('is disabled and aria-busy while loading', () => {
    render(<Button loading>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });
});

describe('Alert', () => {
  it('uses role=alert for errors and role=status otherwise', () => {
    const { rerender } = render(<Alert variant="error" title="Oops" />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    rerender(<Alert variant="success" title="Done" />);
    expect(screen.getByRole('status')).toBeInTheDocument();
  });
});

describe('PageHeader and Breadcrumbs', () => {
  it('renders one h1, a breadcrumb trail and marks the current page', () => {
    render(
      <PageHeader
        title="example.com"
        description="Details"
        breadcrumbs={[{ label: 'Domains', href: '/dashboard/domains' }, { label: 'example.com' }]}
      />,
    );
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Domains' })).toHaveAttribute('href', '/dashboard/domains');
    expect(screen.getByText('example.com', { selector: 'span' })).toHaveAttribute('aria-current', 'page');
  });

  it('renders nothing for an empty trail', () => {
    const { container } = render(<Breadcrumbs items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('EmptyState', () => {
  it('shows title, description and action', () => {
    render(<EmptyState title="Nothing here" description="Add one" action={<button type="button">Add</button>} />);
    expect(screen.getByRole('heading', { name: 'Nothing here' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
  });
});

describe('isNavActive', () => {
  it('matches section roots exactly and children by prefix', () => {
    expect(isNavActive('/dashboard', { href: '/dashboard', exact: true })).toBe(true);
    expect(isNavActive('/dashboard/domains', { href: '/dashboard', exact: true })).toBe(false);
    expect(isNavActive('/dashboard/domains/abc', { href: '/dashboard/domains' })).toBe(true);
    expect(isNavActive('/dashboard/domainsx', { href: '/dashboard/domains' })).toBe(false);
    expect(isNavActive('/admin/', { href: '/admin', exact: true })).toBe(true);
  });
});

describe('OnboardingChecklist', () => {
  it('reflects real counts and points to the first incomplete step', () => {
    render(<OnboardingChecklist domainCount={1} verifiedDomainCount={0} scanCount={0} canManage />);
    expect(screen.getByText('1 of 3 steps done')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Scan a domain' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Add a domain' })).toBeNull();
  });

  it('puts the first scan before saving and verifying the domain', () => {
    const { rerender } = render(
      <OnboardingChecklist domainCount={0} verifiedDomainCount={0} scanCount={1} canManage />,
    );
    expect(screen.getByRole('link', { name: 'Add a domain' })).toBeInTheDocument();
    rerender(<OnboardingChecklist domainCount={1} verifiedDomainCount={0} scanCount={1} canManage />);
    expect(screen.getByRole('link', { name: 'Verify domain' })).toBeInTheDocument();
  });

  it('hides actions for view-only roles', () => {
    render(<OnboardingChecklist domainCount={0} verifiedDomainCount={0} scanCount={0} canManage={false} />);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('renders nothing once every step is done', () => {
    const { container } = render(
      <OnboardingChecklist domainCount={2} verifiedDomainCount={1} scanCount={3} canManage />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('FreeVsAccount', () => {
  it('shows the Scan / Fix / Protect ladder with prices from the pricing defaults', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FreeVsAccount />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Free check' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Done for You' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Protect' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See Done for You' })).toHaveAttribute('href', '/done-for-you');
    expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/pricing');
    expect(screen.getByRole('link', { name: 'Scan your domain' })).toHaveAttribute('href', '/#hero-scanner');
  });
});

describe('ToastProvider live region', () => {
  function Trigger({ variant }: Readonly<{ variant: 'error' | 'success' }>) {
    const { showToast } = useToast();
    return <button onClick={() => showToast('Saved it', variant)}>go</button>;
  }

  it('keeps the live region mounted before any toast and announces errors with role=alert', () => {
    render(
      <ToastProvider>
        <Trigger variant="error" />
      </ToastProvider>,
    );
    expect(screen.getByTestId('toast-region')).toHaveAttribute('aria-live', 'polite');
    fireEvent.click(screen.getByText('go'));
    expect(screen.getByRole('alert')).toHaveTextContent('Saved it');
  });

  it('keeps error toasts longer than success toasts', () => {
    jest.useFakeTimers();
    try {
      const { unmount } = render(
        <ToastProvider>
          <Trigger variant="error" />
        </ToastProvider>,
      );
      fireEvent.click(screen.getByText('go'));
      act(() => { jest.advanceTimersByTime(5000); });
      expect(screen.getByRole('alert')).toBeInTheDocument();
      act(() => { jest.advanceTimersByTime(6000); });
      expect(screen.queryByRole('alert')).toBeNull();
      unmount();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('OnboardingChecklist fix step', () => {
  it('adds a "fix" step that points to the fix page once earlier steps are done', () => {
    render(
      <OnboardingChecklist domainCount={1} verifiedDomainCount={1} scanCount={1} canManage urgentFixCount={2} />,
    );
    expect(screen.getByText('3 of 4 steps done')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Fix my email' })).toHaveAttribute(
      'href',
      '/dashboard/fix-recommendations',
    );
  });
});

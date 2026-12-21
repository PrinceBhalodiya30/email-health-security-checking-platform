import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  buildDeveloperMailto,
  GuidedDnsStep,
  type DnsGuidance,
} from '@/features/dns-guidance/guided-dns-step';
import { VerificationCard } from '@/features/domains/detail/verification-panels';
import { apiRequest } from '@/lib/api/client';

jest.mock('@/lib/api/client', () => ({
  ...jest.requireActual('@/lib/api/client'),
  apiRequest: jest.fn(),
}));
const apiMock = apiRequest as jest.MockedFunction<typeof apiRequest>;

const guidance: DnsGuidance = {
  detected: 'godaddy',
  detectedLabel: 'GoDaddy',
  selected: 'godaddy',
  selectedLabel: 'GoDaddy',
  options: [
    { id: 'godaddy', label: 'GoDaddy' },
    { id: 'namecheap', label: 'Namecheap' },
    { id: 'generic', label: 'Other / not sure' },
  ],
  steps: ['Sign in to GoDaddy and open DNS.', 'Save the record, then press "Check now".'],
};
const record = { type: 'TXT', host: '_emailhealth-verify.shop.example', value: 'emailhealth-verify=abc123' };

function renderStep(over: Partial<React.ComponentProps<typeof GuidedDnsStep>> = {}) {
  const props: React.ComponentProps<typeof GuidedDnsStep> = {
    domain: 'shop.example',
    why: 'Because it proves the domain is yours.',
    records: [record],
    guidance,
    onProviderChange: jest.fn(),
    onCheck: jest.fn(),
    isChecking: false,
    canCheck: true,
    developerSubject: 'Please add a DNS record',
    ...over,
  };
  render(<GuidedDnsStep {...props} />);
  return props;
}

describe('GuidedDnsStep', () => {
  it('leads with the why, the provider steps and shows the DNS record values with copy buttons', () => {
    renderStep();
    expect(screen.getByText('Because it proves the domain is yours.')).toBeInTheDocument();
    expect(screen.getByText('Sign in to GoDaddy and open DNS.')).toBeInTheDocument();
    expect(screen.getByText(/GoDaddy \(we think this one\)/)).toBeInTheDocument();
    expect(screen.getByText('TXT')).toBeInTheDocument();
    expect(screen.getByText('_emailhealth-verify.shop.example')).toBeInTheDocument();
    expect(screen.getByText('emailhealth-verify=abc123')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy the name' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy the value' })).toBeInTheDocument();
  });

  it('reports a provider change, mapping the detected provider back to null', () => {
    const props = renderStep();
    const select = screen.getByLabelText(/Where did you buy your domain/);
    fireEvent.change(select, { target: { value: 'namecheap' } });
    expect(props.onProviderChange).toHaveBeenLastCalledWith('namecheap');
    fireEvent.change(select, { target: { value: 'godaddy' } });
    expect(props.onProviderChange).toHaveBeenLastCalledWith(null);
  });

  it('checks on demand and explains a miss with retry guidance', () => {
    const props = renderStep({ result: { ok: false, message: 'We could not see it yet.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    expect(props.onCheck).toHaveBeenCalled();
    expect(screen.getByText('We could not see it yet.')).toBeInTheDocument();
    expect(screen.getByText(/Not showing up\?/)).toBeInTheDocument();
    expect(screen.getByText(/5 to 30 minutes/)).toBeInTheDocument();
  });

  it('hides Check now for viewers and only offers Done for You when a link is given', () => {
    renderStep({ canCheck: false });
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
    expect(screen.queryByText('Have us do it for you')).toBeNull();
  });

  it('shows Done for You when a link is supplied and builds a developer email', () => {
    renderStep({ doneForYouHref: '/dashboard/orders/new' });
    expect(screen.getByText('Have us do it for you')).toHaveAttribute('href', '/dashboard/orders/new');
    const mail = screen.getByText('Email these steps to my developer').closest('a');
    const href = mail?.getAttribute('href') ?? '';
    expect(href.startsWith('mailto:?subject=')).toBe(true);
    const body = decodeURIComponent(href.split('&body=')[1]);
    expect(body).toContain('_emailhealth-verify.shop.example');
    expect(body).toContain('emailhealth-verify=abc123');
    expect(body).toContain('1. Sign in to GoDaddy');
  });

  it('builds a mailto without steps when guidance is unavailable', () => {
    const href = buildDeveloperMailto({ subject: 'S', domain: 'd.com', steps: [], records: [record] });
    expect(decodeURIComponent(href)).not.toContain('Steps:');
  });
});

describe('VerificationCard', () => {
  const dom = { id: 'dom-1', name: 'shop.example', isVerified: false, verifiedAt: null, dnsProvider: null, mailProvider: null };
  function renderCard(over: Partial<React.ComponentProps<typeof VerificationCard>> = {}) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const props: React.ComponentProps<typeof VerificationCard> = {
      dom,
      ver: undefined,
      challenge: null,
      verifyMsg: null,
      isIssuing: false,
      isVerifying: false,
      onIssueChallenge: jest.fn(),
      onVerifyNow: jest.fn(),
      canEdit: true,
      ...over,
    };
    render(
      <QueryClientProvider client={client}>
        <VerificationCard {...props} />
      </QueryClientProvider>,
    );
    return props;
  }

  beforeEach(() => apiMock.mockReset());

  it('uses plain language and no raw record before a code exists', () => {
    renderCard();
    expect(screen.getByText('Confirm you own this domain')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Get your confirmation code' })).toBeInTheDocument();
    expect(screen.queryByText(/TXT/)).toBeNull();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('loads provider guidance once a code exists and lets the user switch provider', async () => {
    apiMock.mockResolvedValue(guidance);
    renderCard({
      challenge: { txtName: record.host, txtValue: record.value, expiresAt: '2026-12-25T00:00:00Z' },
    });
    expect(await screen.findByText('Sign in to GoDaddy and open DNS.')).toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledWith('/domains/dom-1/verification/dns-guidance');
    fireEvent.change(screen.getByLabelText(/Where did you buy your domain/), {
      target: { value: 'namecheap' },
    });
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/domains/dom-1/verification/dns-guidance?provider=namecheap'),
    );
  });

  it('still shows usable steps and an apology when guidance fails to load', async () => {
    apiMock.mockRejectedValue(new Error('boom'));
    const props = renderCard({
      challenge: { txtName: record.host, txtValue: record.value, expiresAt: '2026-12-25T00:00:00Z' },
    });
    expect(await screen.findByText(/couldn’t load steps for your provider/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    expect(props.onVerifyNow).toHaveBeenCalled();
  });

  it('shows a friendly confirmed state with raw status tucked away', () => {
    renderCard({
      dom: { ...dom, isVerified: true, verifiedAt: '2026-12-20T10:00:00Z' },
      ver: {
        domainId: 'dom-1', domain: 'shop.example', verificationStatus: 'VERIFIED', method: 'DNS_TXT',
        txtName: record.host, verifiedAt: '2026-12-20T10:00:00Z', lastCheckedAt: null, failureCount: 0,
        graceUntil: null, hasActiveChallenge: false, challengeExpiresAt: null,
      },
    });
    expect(screen.getByText(/Domain confirmed on/)).toBeInTheDocument();
    expect(screen.getByText('Show technical details').closest('details')).not.toHaveAttribute('open');
  });
});

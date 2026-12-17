'use client';

import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle, CircleDot } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { fetchCloudflareDomainState, fetchCloudflareHistory } from '@/features/pro/api/pro.api';

type StepState = 'done' | 'current' | 'todo';

interface SetupStep {
  title: string;
  hint: string;
  state: StepState;
}

/**
 * Guided setup overview. It reads the same cached query as CloudflareCard, so
 * every state shown is real connection data, never an assumed one.
 */
export function CloudflareSetupSteps({ domainId }: Readonly<{ domainId: string }>) {
  const state = useQuery({
    queryKey: ['cloudflare-domain', domainId],
    queryFn: () => fetchCloudflareDomainState(domainId),
  });
  // Same query key as CloudflareHistory, so this shares its cache.
  const history = useQuery({
    queryKey: ['cloudflare-history', domainId],
    queryFn: () => fetchCloudflareHistory(domainId),
    enabled: Boolean(state.data?.connected),
  });
  const d = state.data;
  if (!d || !d.configured) return null;

  const connected = d.connected;
  const zoneChosen = Boolean(d.zone);
  const verified = d.domainVerified;
  const changeApplied = (history.data ?? []).some(
    (h) => !h.isRollback && (h.status === 'VERIFIED' || h.status === 'VERIFICATION_PENDING'),
  );

  const order: Array<[string, string, boolean]> = [
    ['Verify domain ownership', 'DNS changes are limited to domains you have proven you own.', verified],
    ['Connect Cloudflare', 'Paste an API token with Zone → DNS → Edit, limited to one zone if you can.', connected],
    ['Choose the zone', `Pick the zone that contains ${d.domainName}.`, zoneChosen],
    ['Review and apply proposals', 'Preview the exact record change, confirm, then verify with DNS.', changeApplied],
  ];
  const firstOpen = order.findIndex(([, , done]) => !done);
  const steps: SetupStep[] = order.map(([title, hint, done], i) => ({
    title,
    hint,
    state: done ? 'done' : i === firstOpen ? 'current' : 'todo',
  }));
  const statusText = connected ? 'Connected' : 'Not connected';

  return (
    <Card data-testid="cloudflare-setup-steps">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-body font-semibold text-on-surface">Setup</h2>
        <span
          className={`rounded-full px-2 py-0.5 text-caption font-medium ${
            connected ? 'bg-pass-container text-on-pass-container' : 'bg-surface-muted text-on-surface-muted'
          }`}
        >
          {statusText}
          {connected && d.tokenLast4 ? ` · token ending ${d.tokenLast4}` : ''}
        </span>
      </div>
      <ol className="mt-3 space-y-2">
        {steps.map((step, i) => {
          const Icon = step.state === 'done' ? CheckCircle2 : step.state === 'current' ? CircleDot : Circle;
          return (
            <li key={step.title} className="flex items-start gap-2.5" aria-current={step.state === 'current' ? 'step' : undefined}>
              <Icon
                className={`mt-0.5 h-4 w-4 shrink-0 ${step.state === 'done' ? 'text-pass' : step.state === 'current' ? 'text-primary' : 'text-on-surface-muted'}`}
                aria-hidden="true"
              />
              <div>
                <p className="text-body-sm font-medium text-on-surface">
                  {i + 1}. {step.title}
                  <span className="sr-only">
                    {step.state === 'done' ? ' (done)' : step.state === 'current' ? ' (next)' : ' (not started)'}
                  </span>
                </p>
                <p className="text-caption text-on-surface-muted">{step.hint}</p>
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

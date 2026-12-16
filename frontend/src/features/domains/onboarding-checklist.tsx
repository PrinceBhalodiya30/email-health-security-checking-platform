import { CheckCircle2, Circle } from 'lucide-react';
import Link from 'next/link';
import { getButtonClassName } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';

interface Step {
  key: string;
  title: string;
  detail: string;
  done: boolean;
  href: string;
  cta: string;
}

/**
 * First-run guidance. Every step's completion comes from real counts (domains, verified domains,
 * scans) passed by the caller; nothing is assumed. Renders nothing once all steps are done.
 */
export function OnboardingChecklist({
  domainCount,
  verifiedDomainCount,
  scanCount,
  canManage,
}: Readonly<{
  domainCount: number;
  verifiedDomainCount: number;
  scanCount: number;
  canManage: boolean;
}>) {
  const steps: Step[] = [
    {
      key: 'add',
      title: 'Add your store domain',
      detail: 'Tell Sendora which domain sends your store email.',
      done: domainCount > 0,
      href: '/dashboard/domains',
      cta: 'Add a domain',
    },
    {
      key: 'verify',
      title: 'Verify you own it',
      detail: 'Verification unlocks DNS fix tools and lets you choose the domain for Protect monitoring.',
      done: verifiedDomainCount > 0,
      href: '/dashboard/domains',
      cta: 'Verify domain',
    },
    {
      key: 'scan',
      title: 'Run your first scan',
      detail: 'See your score and the fixes that matter most.',
      done: scanCount > 0,
      href: '/dashboard/domains',
      cta: 'Open domains',
    },
  ];
  const completed = steps.filter((s) => s.done).length;
  if (completed === steps.length) return null;
  const next = steps.find((s) => !s.done);

  return (
    <Card aria-labelledby="onboarding-title">
      <CardHeader
        title={<span id="onboarding-title">Get started</span>}
        description={`${completed} of ${steps.length} steps done`}
      />
      <ol className="space-y-3">
        {steps.map((step) => (
          <li key={step.key} className="flex items-start gap-3">
            {step.done ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-pass" aria-hidden="true" />
            ) : (
              <Circle className="mt-0.5 h-5 w-5 shrink-0 text-on-surface-muted" aria-hidden="true" />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-body font-semibold text-on-surface">
                {step.title}
                <span className="sr-only">{step.done ? ' (done)' : ' (to do)'}</span>
              </p>
              <p className="text-body-sm text-on-surface-muted">{step.detail}</p>
            </div>
            {canManage && next?.key === step.key && (
              <Link href={step.href} className={getButtonClassName('primary', 'sm', 'shrink-0')}>
                {step.cta}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}

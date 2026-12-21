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
  urgentFixCount,
  protectActive,
}: Readonly<{
  domainCount: number;
  verifiedDomainCount: number;
  scanCount: number;
  canManage: boolean;
  /** Total urgent findings across domains; omit when unknown (hides the fix step). */
  urgentFixCount?: number;
  /** Whether the workspace has Protect; omit when unknown (hides the step). */
  protectActive?: boolean;
}>) {
  // Scan first: it needs nothing set up and shows value straight away. Saving and verifying
  // the domain come next because they unlock DNS fix tools and Protect.
  const steps: Step[] = [
    {
      key: 'scan',
      title: 'Run your first scan',
      detail: 'See your score and the fixes that matter most.',
      done: scanCount > 0,
      href: '/dashboard/domains',
      cta: 'Scan a domain',
    },
    {
      key: 'add',
      title: 'Save your store domain',
      detail: 'Keep it in your workspace to re-scan it and track its score.',
      done: domainCount > 0,
      href: '/dashboard/domains',
      cta: 'Add a domain',
    },
    {
      key: 'verify',
      title: 'Prove you own it',
      detail: 'Verification unlocks the DNS fix tools and lets you choose the domain for Protect.',
      done: verifiedDomainCount > 0,
      href: '/dashboard/domains',
      cta: 'Verify domain',
    },
  ];
  if (urgentFixCount !== undefined) {
    steps.push({
      key: 'fix',
      title: 'Fix your biggest problem',
      detail: 'Our step-by-step guide walks you through it, and you can ask us to do it for you.',
      done: scanCount > 0 && urgentFixCount === 0,
      href: '/dashboard/fix-recommendations',
      cta: 'Fix my email',
    });
  }
  if (protectActive !== undefined) {
    steps.push({
      key: 'protect',
      title: 'Turn on fake-email protection',
      detail: 'Get alerts when someone pretends to be you or your settings break.',
      done: protectActive,
      href: '/dashboard/protected-domains',
      cta: 'See Protect',
    });
  }
  const completed = steps.filter((s) => s.done).length;
  if (completed === steps.length) return null;
  const next = steps.find((s) => !s.done);

  return (
    <Card aria-labelledby="onboarding-title">
      <CardHeader
        title={<span id="onboarding-title">Next steps</span>}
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

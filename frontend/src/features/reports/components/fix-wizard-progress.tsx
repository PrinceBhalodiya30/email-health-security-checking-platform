import { CheckCircle2, Circle, CircleDot } from 'lucide-react';
import Link from 'next/link';

export interface WizardProgressStep {
  id: string;
  stepOrder: number;
  title: string;
  userConfirmed: boolean;
  technicallyVerified: boolean;
}

type StepState = 'verified' | 'applied' | 'todo';

function stateOf(step: WizardProgressStep): StepState {
  if (step.technicallyVerified) return 'verified';
  if (step.userConfirmed) return 'applied';
  return 'todo';
}

const STATE_LABEL: Record<StepState, string> = {
  verified: 'Confirmed by us',
  applied: "You said it's done, waiting for us to confirm",
  todo: 'To do',
};

/** Persistent step indicator. Status is shown by icon and text, not colour alone. */
export function FixWizardProgress({ steps }: Readonly<{ steps: WizardProgressStep[] }>) {
  if (steps.length === 0) return null;
  const verified = steps.filter((s) => s.technicallyVerified).length;
  const applied = steps.filter((s) => s.userConfirmed && !s.technicallyVerified).length;

  return (
    <nav
      aria-label="Fix Wizard progress"
      className="sticky top-0 z-10 rounded-xl border border-outline-subtle bg-surface p-4"
    >
      <p className="text-body-sm font-semibold text-on-surface" data-testid="wizard-progress-summary">
        {verified} of {steps.length} confirmed
        {applied > 0 ? ` · ${applied} done, waiting for us to confirm` : ''}
      </p>
      <ol className="mt-3 flex flex-wrap gap-2">
        {steps.map((step) => {
          const state = stateOf(step);
          const Icon = state === 'verified' ? CheckCircle2 : state === 'applied' ? CircleDot : Circle;
          return (
            <li key={step.id}>
              <a
                href={`#fix-step-${step.id}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-outline-subtle px-3 py-1 text-caption font-medium text-on-surface hover:bg-surface-subtle"
              >
                <Icon
                  className={`h-3.5 w-3.5 ${state === 'verified' ? 'text-pass' : state === 'applied' ? 'text-primary' : 'text-on-surface-muted'}`}
                  aria-hidden="true"
                />
                <span>
                  Step {step.stepOrder}
                  <span className="sr-only">: {step.title}. {STATE_LABEL[state]}</span>
                </span>
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * Success screen. Only claims success when every step has been technically
 * verified by a DNS check; merely marking steps applied is not success.
 */
export function FixWizardOutcome({
  steps,
  onRescan,
  rescanPending,
}: Readonly<{
  steps: WizardProgressStep[];
  onRescan: () => void;
  rescanPending: boolean;
}>) {
  if (steps.length === 0) return null;
  const allVerified = steps.every((s) => s.technicallyVerified);
  const allApplied = steps.every((s) => s.userConfirmed || s.technicallyVerified);

  if (allVerified) {
    return (
      <div
        role="status"
        className="rounded-xl border border-pass/30 bg-pass-container p-5 text-on-pass-container"
      >
        <p className="flex items-center gap-2 text-h3 font-semibold">
          <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
          All fixes confirmed
        </p>
        <p className="mt-1 text-body-sm">
          We checked every step and each fix is in place. Scan again to update your score and
          report.
        </p>
        <button
          type="button"
          onClick={onRescan}
          disabled={rescanPending}
          className="mt-3 cursor-pointer rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60"
        >
          {rescanPending ? 'Starting...' : 'Scan again'}
        </button>
        <div className="mt-4 border-t border-pass/30 pt-3 text-body-sm">
          <p className="font-semibold">What next?</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>
              <Link href="/dashboard/dmarc" className="font-semibold underline">
                Turn on fake-email protection
              </Link>{' '}
              so scammers can’t send emails that look like they’re from your shop.
            </li>
            <li>
              <Link href="/dashboard/protected-domains" className="font-semibold underline">
                Keep watching with Protect
              </Link>{' '}
              and we’ll tell you if anything breaks again.
            </li>
          </ul>
        </div>
      </div>
    );
  }

  if (allApplied) {
    return (
      <div role="status" className="rounded-xl border border-outline-subtle bg-surface-subtle p-4 text-body-sm text-on-surface">
        <strong>You’ve marked every step as done.</strong> They’re not confirmed until we check them.
        Press &ldquo;Check now&rdquo; on each step (changes can take a few hours to show up).
      </div>
    );
  }

  return null;
}

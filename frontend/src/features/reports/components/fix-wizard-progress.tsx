import { CheckCircle2, Circle, CircleDot } from 'lucide-react';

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
  verified: 'Verified by DNS',
  applied: 'Marked applied, not yet verified',
  todo: 'Not done',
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
        {verified} of {steps.length} verified by DNS
        {applied > 0 ? ` · ${applied} applied, awaiting verification` : ''}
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
          All fixes verified by DNS
        </p>
        <p className="mt-1 text-body-sm">
          Every step was confirmed by a fresh DNS check. Run a verification rescan to update your
          score and report.
        </p>
        <button
          type="button"
          onClick={onRescan}
          disabled={rescanPending}
          className="mt-3 cursor-pointer rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60"
        >
          {rescanPending ? 'Starting...' : 'Run Verification Rescan'}
        </button>
      </div>
    );
  }

  if (allApplied) {
    return (
      <div role="status" className="rounded-xl border border-outline-subtle bg-surface-subtle p-4 text-body-sm text-on-surface">
        <strong>All steps marked as applied.</strong> They are not confirmed until DNS checks pass.
        Use &ldquo;Verify with DNS&rdquo; on each step (DNS changes can take time to propagate).
      </div>
    );
  }

  return null;
}

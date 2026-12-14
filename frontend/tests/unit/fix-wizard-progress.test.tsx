import { fireEvent, render, screen } from '@testing-library/react';
import {
  FixWizardOutcome,
  FixWizardProgress,
  type WizardProgressStep,
} from '@/features/reports/components/fix-wizard-progress';

const step = (n: number, userConfirmed: boolean, technicallyVerified: boolean): WizardProgressStep => ({
  id: `s${n}`,
  stepOrder: n,
  title: `Fix ${n}`,
  userConfirmed,
  technicallyVerified,
});

describe('FixWizardProgress', () => {
  it('counts only DNS-verified steps as verified', () => {
    render(<FixWizardProgress steps={[step(1, true, true), step(2, true, false), step(3, false, false)]} />);
    expect(screen.getByTestId('wizard-progress-summary').textContent).toBe(
      '1 of 3 verified by DNS · 1 applied, awaiting verification',
    );
    expect(screen.getByRole('link', { name: /Step 2\s*:\s*Fix 2\.\s*Marked applied, not yet verified/ })).toBeTruthy();
  });
});

describe('FixWizardOutcome', () => {
  it('shows success only when every step is technically verified', () => {
    const onRescan = jest.fn();
    render(<FixWizardOutcome steps={[step(1, true, true), step(2, true, true)]} onRescan={onRescan} rescanPending={false} />);
    expect(screen.getByText('All fixes verified by DNS')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Run Verification Rescan' }));
    expect(onRescan).toHaveBeenCalledTimes(1);
  });

  it('does not claim success when steps are only marked applied', () => {
    render(<FixWizardOutcome steps={[step(1, true, true), step(2, true, false)]} onRescan={jest.fn()} rescanPending={false} />);
    expect(screen.queryByText('All fixes verified by DNS')).toBeNull();
    expect(screen.getByText(/All steps marked as applied/)).toBeTruthy();
  });

  it('renders nothing while steps are still outstanding', () => {
    const { container } = render(<FixWizardOutcome steps={[step(1, false, false)]} onRescan={jest.fn()} rescanPending={false} />);
    expect(container.textContent).toBe('');
  });
});

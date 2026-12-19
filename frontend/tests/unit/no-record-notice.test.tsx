import { render, screen } from '@testing-library/react';
import { NoRecordNotice } from '@/features/reports/components/no-record-notice';

describe('NoRecordNotice', () => {
  it('explains that no DMARC value is proposed', () => {
    render(<NoRecordNotice checkType="DMARC" hasValue={false} />);
    expect(screen.getByTestId('no-record-proposed').textContent).toMatch(/not proposing a new DMARC/);
  });
  it('explains that no SPF value is proposed', () => {
    render(<NoRecordNotice checkType="SPF" hasValue={false} />);
    expect(screen.getByTestId('no-record-proposed').textContent).toMatch(/cannot safely propose/);
  });
  it('renders nothing when a value exists or for other checks', () => {
    const a = render(<NoRecordNotice checkType="DMARC" hasValue />);
    expect(a.container.textContent).toBe('');
    const b = render(<NoRecordNotice checkType="DKIM" hasValue={false} />);
    expect(b.container.textContent).toBe('');
  });
});

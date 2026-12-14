import { render } from '@testing-library/react';
import { Card } from '@/components/ui/card';

function cardClass(node: React.ReactElement): string {
  const { container } = render(node);
  return (container.firstChild as HTMLElement).className;
}

describe('Card padding', () => {
  it('uses the responsive default padding', () => {
    const cls = cardClass(<Card>x</Card>);
    expect(cls).toContain('p-4');
    expect(cls).toContain('sm:p-6');
  });

  it('padding="none" leaves no padding class, including at sm and up', () => {
    const cls = cardClass(<Card padding="none">x</Card>);
    expect(cls).not.toMatch(/(^|\s)(sm:)?p-\d/);
  });

  it('an explicit p-* class replaces the default instead of being overridden at sm', () => {
    const cls = cardClass(<Card className="p-4">x</Card>);
    expect(cls).not.toContain('sm:p-6');
    expect(cls).toContain('p-4');
  });
});

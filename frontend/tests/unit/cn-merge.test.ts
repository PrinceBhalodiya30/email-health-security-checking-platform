import { cn } from '@/lib/utils/cn';
import { getButtonClassName } from '@/components/ui/button';

describe('cn() with custom @theme font-size tokens', () => {
  it.each(['caption', 'body-sm', 'body', 'h3', 'h2', 'h1'])(
    'keeps text color when text-%s is also present',
    (size) => {
      const merged = cn('text-on-primary', `text-${size}`);
      expect(merged).toContain('text-on-primary');
      expect(merged).toContain(`text-${size}`);
    },
  );

  it('still lets a later font-size replace an earlier one', () => {
    const merged = cn('text-body', 'text-body-sm');
    expect(merged).toContain('text-body-sm');
    expect(merged.split(' ')).not.toContain('text-body');
  });

  it('keeps on-primary / on-error text colors on Button class names', () => {
    expect(getButtonClassName('primary', 'md')).toContain('text-on-primary');
    expect(getButtonClassName('primary', 'sm')).toContain('text-on-primary');
    expect(getButtonClassName('danger', 'md')).toContain('text-on-error');
  });
});

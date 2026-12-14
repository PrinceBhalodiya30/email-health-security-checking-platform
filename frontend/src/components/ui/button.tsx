import { ButtonHTMLAttributes, forwardRef } from 'react';
import { cn } from '@/lib/utils/cn';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger' | 'danger-solid' | 'ghost' | 'link';
  size?: 'sm' | 'md' | 'lg' | 'icon';
  /** Shows a spinner, disables the button and sets aria-busy. */
  loading?: boolean;
}

export function getButtonClassName(
  variant: ButtonProps['variant'] = 'primary',
  size: ButtonProps['size'] = 'md',
  className?: string,
): string {
  const variantClasses = {
    primary:
      'bg-primary text-on-primary hover:bg-primary-hover focus-visible:ring-primary',
    secondary:
      'bg-surface text-on-surface border border-outline hover:bg-surface-subtle focus-visible:ring-primary',
    danger:
      'bg-error-container text-on-error-container border border-error/30 hover:bg-error/15 focus-visible:ring-error',
    'danger-solid':
      'bg-error text-on-error hover:opacity-90 focus-visible:ring-error',
    link: 'min-h-0 bg-transparent px-0 text-primary underline-offset-2 hover:underline focus-visible:ring-primary',
    ghost:
      'bg-transparent text-on-surface-subtle hover:bg-surface-muted hover:text-on-surface focus-visible:ring-primary',
  }[variant];

  const sizeClasses = {
    // sm/md are compact on fine pointers (mouse) and keep a 44px touch target on touch devices.
    sm: 'min-h-9 pointer-coarse:min-h-[44px] min-w-9 pointer-coarse:min-w-[44px] px-3.5 py-1.5 text-body-sm leading-[18px]',
    md: 'min-h-10 pointer-coarse:min-h-[44px] min-w-10 pointer-coarse:min-w-[44px] px-5 py-2 text-body leading-[20px]',
    lg: 'min-h-12 min-w-[44px] px-6 py-3 text-body leading-[20px]',
    icon: 'h-9 w-9 pointer-coarse:h-[44px] pointer-coarse:w-[44px] p-0',
  }[size];

  return cn(
    'inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-all duration-150 ease-out active:scale-[0.97] active:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 whitespace-nowrap cursor-pointer',
    variantClasses,
    sizeClasses,
    className,
  );
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { className, variant = 'primary', size = 'md', type = 'button', loading = false, disabled, children, ...props },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        className={getButtonClassName(variant, size, className)}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        {...props}
      >
        {loading && (
          <span
            aria-hidden="true"
            className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"
          />
        )}
        {children}
      </button>
    );
  },
);

Button.displayName = 'Button';

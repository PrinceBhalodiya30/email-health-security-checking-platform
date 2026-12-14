import type { SVGProps } from 'react';

/**
 * Sendora brand mark retrieved from the Stitch design system.
 */
export function SendoraLogoMark(props: Readonly<SVGProps<SVGSVGElement>>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path
        d="M12 2.5L4.5 5.8V11.4C4.5 16.3 7.7 20.8 12 22C16.3 20.8 19.5 16.3 19.5 11.4V5.8L12 2.5Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path
        d="M15 8.8H10.6C9.6 8.8 8.8 9.6 8.8 10.6C8.8 11.6 9.6 12.2 10.6 12.2H13.4C14.4 12.2 15.2 12.8 15.2 13.8C15.2 14.8 14.4 15.6 13.4 15.6H9"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

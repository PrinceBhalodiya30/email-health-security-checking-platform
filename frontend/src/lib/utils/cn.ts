import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * Custom `@theme` font-size tokens (see styles/globals.css `--text-*`). Without registering them,
 * tailwind-merge treats `text-body-sm` etc. as text *colors* and strips `text-on-primary` and friends.
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['caption', 'body-sm', 'body', 'h3', 'h2', 'h1'] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

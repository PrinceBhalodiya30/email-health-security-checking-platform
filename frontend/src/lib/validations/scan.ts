import { z } from 'zod';

const DOMAIN_REGEX =
  /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

function trimTrailingDots(value: string): string {
  let result = value;
  while (result.endsWith('.')) {
    result = result.slice(0, -1);
  }
  return result;
}

function normalizeDomainInput(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed.includes('@')) {
    return trimmed;
  }

  let candidate = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      candidate = new URL(trimmed).hostname;
    } catch {
      candidate = trimmed.replace(/^https?:\/\//i, '');
    }
  }

  // Strip any path, query, fragment, or port if pasted without a scheme
  candidate = candidate.split('/')[0]?.split('?')[0]?.split('#')[0]?.split(':')[0] ?? '';
  return trimTrailingDots(candidate);
}

export const domainScanSchema = z.object({
  domain: z
    .string()
    .trim()
    .min(3, 'Enter a valid domain such as shop.example.com')
    .max(253, 'Domain is too long')
    .refine(
      (val) => !/^https?:\/\//i.test(val),
      'Enter a bare domain only (for example: shop.example.com)',
    )
    .refine(
      (val) => !val.includes('/') && !val.includes('?') && !val.includes('#'),
      'Enter a bare domain only (for example: shop.example.com)',
    )
    .transform((val) => normalizeDomainInput(val))
    .refine(
      (val) => !val.includes('@'),
      'Enter a domain name, not an email address (without @)',
    )
    .refine(
      (val) => DOMAIN_REGEX.test(val),
      'Enter a valid public domain name (e.g. yourdomain.com)',
    ),
  captchaToken: z.string().optional(),
});

export type DomainScanFormValues = z.infer<typeof domainScanSchema>;

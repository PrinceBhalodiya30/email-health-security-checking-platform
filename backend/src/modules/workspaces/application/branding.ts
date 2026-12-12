import { BadRequestException } from '@nestjs/common';
import { isIP } from 'node:net';

export interface BrandingInput {
  companyName?: string | null;
  logoUrl?: string | null;
  brandColor?: string | null;
  reportFooter?: string | null;
}

export interface Branding {
  companyName: string | null;
  logoUrl: string | null;
  brandColor: string | null;
  reportFooter: string | null;
}

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function cleanText(
  value: string | null | undefined,
  max: number,
  field: string,
) {
  if (value === null || value === undefined) return null;
  const text = value.replace(CONTROL_CHARS, '').trim();
  if (text.length === 0) return null;
  if (text.length > max) {
    throw new BadRequestException(
      `${field} must be at most ${max} characters.`,
    );
  }
  return text;
}

/**
 * Logos are only ever rendered by the viewer's browser (never fetched by the
 * server), so the risks are script/data URLs and credentials in the URL. We
 * accept https only, without userinfo, and refuse local/private literals so a
 * report can never be used to make a viewer's browser probe their network.
 */
export function validateLogoUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw.trim() === '') return null;
  if (raw.length > 500) {
    throw new BadRequestException('Logo URL must be at most 500 characters.');
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new BadRequestException('Logo URL must be a valid https URL.');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new BadRequestException('Logo URL must be a plain https URL.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const privateV4 =
    /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(
      host,
    );
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    privateV4 ||
    (isIP(host) === 6 && (host === '::1' || /^(fc|fd|fe80)/.test(host))) ||
    (!host.includes('.') && isIP(host) === 0)
  ) {
    throw new BadRequestException('Logo URL must point to a public host.');
  }
  return url.toString();
}

export function normaliseBranding(input: BrandingInput): Branding {
  const color = input.brandColor ?? null;
  if (color !== null && !HEX_COLOR.test(color)) {
    throw new BadRequestException('Brand colour must look like #1A2B3C.');
  }
  return {
    companyName: cleanText(input.companyName, 80, 'Company name'),
    logoUrl: validateLogoUrl(input.logoUrl),
    brandColor: color ? color.toUpperCase() : null,
    reportFooter: cleanText(input.reportFooter, 500, 'Report footer'),
  };
}

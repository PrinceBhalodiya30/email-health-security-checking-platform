import { randomBytes } from 'node:crypto';

/**
 * Store Trust Badge domain rules. Pure and framework-free.
 *
 * FRESHNESS POLICY (so an old badge cannot mislead visitors):
 *   scan age <= 30 days   -> "current": grade, score and scan date shown normally.
 *   31 - 90 days          -> "aging":   grade shown, but visibly marked "last scan N days ago"
 *                                      and drawn in a muted style.
 *   > 90 days             -> "expired": the grade is NOT shown ("Not recently verified").
 * Only COMPLETE scans ever feed a badge (PARTIAL scans did not assess every check).
 */
export const BADGE_CURRENT_MAX_DAYS = 30;
export const BADGE_AGING_MAX_DAYS = 90;

export type BadgeFreshness = 'current' | 'aging' | 'expired';
export type BadgeGrade = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface BadgeScanInfo {
  grade: BadgeGrade;
  score: number;
  scannedAt: Date;
}

/** The ONLY data a public badge may expose. */
export interface PublicBadgeView {
  freshness: BadgeFreshness;
  domain: string;
  grade: BadgeGrade | null;
  score: number | null;
  scannedAt: Date;
  ageDays: number;
}

const BADGE_ID_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;
const DAY_MS = 86_400_000;

/** 144 bits of randomness, base64url (24 chars). Not derived from any internal id. */
export function generateBadgeId(): string {
  return randomBytes(18).toString('base64url');
}

export function isValidBadgeId(value: string): boolean {
  return BADGE_ID_PATTERN.test(value);
}

export function badgeAgeDays(scannedAt: Date, now: Date): number {
  return Math.max(
    0,
    Math.floor((now.getTime() - scannedAt.getTime()) / DAY_MS),
  );
}

export function badgeFreshness(ageDays: number): BadgeFreshness {
  if (ageDays <= BADGE_CURRENT_MAX_DAYS) return 'current';
  if (ageDays <= BADGE_AGING_MAX_DAYS) return 'aging';
  return 'expired';
}

export function buildPublicBadgeView(
  domain: string,
  scan: BadgeScanInfo,
  now: Date = new Date(),
): PublicBadgeView {
  const ageDays = badgeAgeDays(scan.scannedAt, now);
  const freshness = badgeFreshness(ageDays);
  const expired = freshness === 'expired';
  return {
    freshness,
    domain,
    grade: expired ? null : scan.grade,
    score: expired ? null : scan.score,
    scannedAt: scan.scannedAt,
    ageDays,
  };
}

// ----------------------------------------------------------------- SVG

export const BADGE_WIDTH = 220;
export const BADGE_HEIGHT = 64;

const GRADE_COLOURS: Record<BadgeGrade, string> = {
  A: '#15803d',
  B: '#4d7c0f',
  C: '#a16207',
  D: '#c2410c',
  E: '#b91c1c',
  F: '#7f1d1d',
};
const MUTED = '#6b7280';

export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function frame(inner: string, title: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BADGE_WIDTH}" height="${BADGE_HEIGHT}" ` +
    `viewBox="0 0 ${BADGE_WIDTH} ${BADGE_HEIGHT}" role="img" aria-label="${escapeXml(title)}">` +
    `<title>${escapeXml(title)}</title>` +
    `<rect x="0.5" y="0.5" width="${BADGE_WIDTH - 1}" height="${BADGE_HEIGHT - 1}" rx="8" fill="#ffffff" stroke="#d1d5db"/>` +
    inner +
    `</svg>`
  );
}

/** Neutral badge: identical for unknown, disabled, deleted and never-scanned badges. */
export function renderUnavailableBadgeSvg(): string {
  return frame(
    `<text x="14" y="28" font-family="Verdana,Arial,sans-serif" font-size="12" font-weight="700" fill="${MUTED}">Email security</text>` +
      `<text x="14" y="46" font-family="Verdana,Arial,sans-serif" font-size="11" fill="${MUTED}">Badge unavailable</text>`,
    'Email security badge unavailable',
  );
}

export function renderBadgeSvg(view: PublicBadgeView): string {
  const domain = escapeXml(truncate(view.domain, 26));
  const date = isoDate(view.scannedAt);
  const font = 'font-family="Verdana,Arial,sans-serif"';

  if (view.freshness === 'expired' || view.grade === null) {
    return frame(
      `<rect x="0.5" y="0.5" width="52" height="${BADGE_HEIGHT - 1}" rx="8" fill="${MUTED}"/>` +
        `<text x="26.5" y="40" ${font} font-size="26" font-weight="700" fill="#ffffff" text-anchor="middle">?</text>` +
        `<text x="64" y="22" ${font} font-size="11" font-weight="700" fill="#111827">${domain}</text>` +
        `<text x="64" y="38" ${font} font-size="10" fill="${MUTED}">Not recently verified</text>` +
        `<text x="64" y="52" ${font} font-size="9" fill="${MUTED}">Last scan ${date}</text>`,
      `Email security not recently verified for ${view.domain}`,
    );
  }

  const aging = view.freshness === 'aging';
  const colour = aging ? MUTED : GRADE_COLOURS[view.grade];
  const note = aging
    ? `Last scan ${view.ageDays} days ago (${date})`
    : `Scanned ${date} · ${view.score}/100`;
  const title = `Email security grade ${view.grade} for ${view.domain}, scanned ${date}${
    aging ? ' (may be outdated)' : ''
  }`;
  return frame(
    `<rect x="0.5" y="0.5" width="52" height="${BADGE_HEIGHT - 1}" rx="8" fill="${colour}"/>` +
      `<text x="26.5" y="42" ${font} font-size="30" font-weight="700" fill="#ffffff" text-anchor="middle">${view.grade}</text>` +
      `<text x="64" y="20" ${font} font-size="9" fill="${MUTED}">EMAIL SECURITY</text>` +
      `<text x="64" y="36" ${font} font-size="11" font-weight="700" fill="#111827">${domain}</text>` +
      `<text x="64" y="52" ${font} font-size="9" fill="${aging ? '#92400e' : MUTED}">${escapeXml(note)}</text>`,
    title,
  );
}

// ----------------------------------------------------------------- embed

export function buildEmbedHtml(params: {
  imageUrl: string;
  landingUrl: string;
  domain: string;
}): string {
  const alt = `Email security badge for ${params.domain}`;
  return (
    `<a href="${escapeXml(params.landingUrl)}" target="_blank" rel="noopener">` +
    `<img src="${escapeXml(params.imageUrl)}" alt="${escapeXml(alt)}" ` +
    `width="${BADGE_WIDTH}" height="${BADGE_HEIGHT}" loading="lazy" style="border:0">` +
    `</a>`
  );
}

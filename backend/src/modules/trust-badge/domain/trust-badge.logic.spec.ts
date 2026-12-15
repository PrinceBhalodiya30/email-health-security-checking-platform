import {
  BADGE_AGING_MAX_DAYS,
  BADGE_CURRENT_MAX_DAYS,
  buildEmbedHtml,
  buildPublicBadgeView,
  badgeFreshness,
  escapeXml,
  generateBadgeId,
  isValidBadgeId,
  renderBadgeSvg,
  renderUnavailableBadgeSvg,
} from './trust-badge.logic';

const NOW = new Date('2026-12-15T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

describe('trust badge logic', () => {
  it('generates unguessable url-safe ids that pass the DB format check', () => {
    const ids = new Set(Array.from({ length: 200 }, generateBadgeId));
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
      expect(isValidBadgeId(id)).toBe(true);
    }
    expect(isValidBadgeId('short')).toBe(false);
    expect(isValidBadgeId('../etc/passwd-padding-padding')).toBe(false);
  });

  it('applies the freshness policy at its boundaries', () => {
    expect(badgeFreshness(0)).toBe('current');
    expect(badgeFreshness(BADGE_CURRENT_MAX_DAYS)).toBe('current');
    expect(badgeFreshness(BADGE_CURRENT_MAX_DAYS + 1)).toBe('aging');
    expect(badgeFreshness(BADGE_AGING_MAX_DAYS)).toBe('aging');
    expect(badgeFreshness(BADGE_AGING_MAX_DAYS + 1)).toBe('expired');
  });

  it('hides grade and score once expired', () => {
    const v = buildPublicBadgeView(
      'shop.example',
      { grade: 'A', score: 95, scannedAt: daysAgo(120) },
      NOW,
    );
    expect(v).toMatchObject({ freshness: 'expired', grade: null, score: null });
    const svg = renderBadgeSvg(v);
    expect(svg).toContain('Not recently verified');
    expect(svg).not.toContain('95/100');
  });

  it('marks aging badges as possibly outdated and shows the scan date', () => {
    const v = buildPublicBadgeView(
      'shop.example',
      { grade: 'B', score: 85, scannedAt: daysAgo(45) },
      NOW,
    );
    const svg = renderBadgeSvg(v);
    expect(v.freshness).toBe('aging');
    expect(svg).toContain('Last scan 45 days ago');
    expect(svg).toContain('may be outdated');
    expect(svg).toContain('2026-10-31');
  });

  it('renders grade, score, domain and date for a current badge', () => {
    const svg = renderBadgeSvg(
      buildPublicBadgeView(
        'shop.example',
        { grade: 'A', score: 95, scannedAt: daysAgo(2) },
        NOW,
      ),
    );
    expect(svg).toContain('shop.example');
    expect(svg).toContain('95/100');
    expect(svg).toContain('2026-12-13');
    expect(svg).toContain('>A<');
  });

  it('escapes hostile text in SVG and embed HTML', () => {
    expect(escapeXml(`<"&'>`)).toBe('&lt;&quot;&amp;&#39;&gt;');
    const svg = renderBadgeSvg(
      buildPublicBadgeView(
        'a"><script>x</script>.example',
        { grade: 'A', score: 90, scannedAt: daysAgo(1) },
        NOW,
      ),
    );
    expect(svg).not.toContain('<script>');
    const html = buildEmbedHtml({
      imageUrl: 'https://api.x/a.svg?"><b>',
      landingUrl: 'https://x/trust/id',
      domain: '"><i>',
    });
    expect(html).not.toContain('"><b>');
    expect(html).not.toContain('<i>');
  });

  it('the unavailable badge reveals nothing', () => {
    const svg = renderUnavailableBadgeSvg();
    expect(svg).toContain('Badge unavailable');
    expect(svg).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

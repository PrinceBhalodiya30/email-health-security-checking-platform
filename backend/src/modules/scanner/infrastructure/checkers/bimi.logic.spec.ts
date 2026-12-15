/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  analyseCertificate,
  analyseLogoSvg,
  assessDmarcForBimi,
  isBimiRecord,
  parseBimiRecord,
} from './bimi.logic';

const fixture = (n: string) =>
  readFileSync(join(__dirname, 'fixtures', n), 'utf8');
const VMC = fixture('vmc-valid.pem');
const PLAIN = fixture('plain-no-bimi.pem');
const NOW = new Date('2026-12-15T12:00:00Z');
const GOOD_SVG =
  '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" version="1.2" baseProfile="tiny-ps" viewBox="0 0 100 100"><title>Shop</title><rect width="100" height="100" fill="#000"/></svg>';

describe('parseBimiRecord', () => {
  it('parses a full record', () => {
    const r = parseBimiRecord(
      'v=BIMI1; l=https://cdn.shop.example/logo.svg; a=https://cdn.shop.example/vmc.pem',
    );
    expect(r).toMatchObject({
      logoUrl: 'https://cdn.shop.example/logo.svg',
      authorityUrl: 'https://cdn.shop.example/vmc.pem',
      declined: false,
      problems: [],
    });
  });
  it('recognises a declination record (empty l=)', () => {
    expect(parseBimiRecord('v=BIMI1; l=;')).toMatchObject({
      declined: true,
      logoUrl: null,
      problems: [],
    });
  });
  it('reports malformed records', () => {
    expect(
      parseBimiRecord('v=BIMI1; a=https://x/v.pem').problems.join(),
    ).toMatch(/l= tag .* missing/);
    expect(
      parseBimiRecord('v=BIMI1; l=http://x/logo.svg').problems.join(),
    ).toMatch(/https/);
    expect(parseBimiRecord('v=BIMI1; l=not a url').problems.join()).toMatch(
      /https/,
    );
    expect(
      parseBimiRecord('l=https://x/logo.svg; v=BIMI1').problems.join(),
    ).toMatch(/start with v=BIMI1/);
    expect(
      parseBimiRecord(
        'v=BIMI1; l=https://x/l.svg; a=ftp://x/v.pem',
      ).problems.join(),
    ).toMatch(/a= certificate URL/);
  });
  it('detects BIMI TXT strings and ignores others', () => {
    expect(isBimiRecord('v=BIMI1; l=https://x')).toBe(true);
    expect(isBimiRecord('v=spf1 -all')).toBe(false);
  });
});

describe('analyseLogoSvg', () => {
  it('passes a clean square tiny-ps SVG but states it is not full validation', () => {
    const r = analyseLogoSvg(GOOD_SVG);
    expect(r.status).toBe('PASS');
    expect(r.detail).toMatch(/NOT validated/);
  });
  it.each([
    [
      'script',
      '<svg version="1.2" baseProfile="tiny-ps" viewBox="0 0 1 1"><script>alert(1)</script></svg>',
    ],
    [
      'raster image',
      '<svg version="1.2" baseProfile="tiny-ps" viewBox="0 0 1 1"><image href="x.png"/></svg>',
    ],
    [
      'external ref',
      '<svg version="1.2" baseProfile="tiny-ps" viewBox="0 0 1 1"><use xlink:href="https://evil/x.svg#a"/></svg>',
    ],
    [
      'event handler',
      '<svg version="1.2" baseProfile="tiny-ps" viewBox="0 0 1 1" onload="x()"></svg>',
    ],
  ])('fails SVG with %s', (_n, svg) => {
    expect(analyseLogoSvg(svg).status).toBe('FAIL');
  });
  it('warns when the profile is not declared or the logo is not square', () => {
    expect(analyseLogoSvg('<svg viewBox="0 0 100 100"></svg>').status).toBe(
      'WARNING',
    );
    expect(
      analyseLogoSvg(
        '<svg version="1.2" baseProfile="tiny-ps" viewBox="0 0 200 100"></svg>',
      ).issues.join(),
    ).toMatch(/not square/);
  });
  it('fails non-SVG content', () => {
    expect(analyseLogoSvg('<html><body>hi</body></html>').status).toBe('FAIL');
    expect(analyseLogoSvg('').status).toBe('FAIL');
  });
});

describe('analyseCertificate', () => {
  it('passes a valid certificate with BIMI EKU, logotype and matching domain', () => {
    const c = analyseCertificate(VMC, 'shop.example', 'shop.example', NOW);
    expect(c).toMatchObject({
      parsed: true,
      domainMatch: true,
      hasBimiEku: true,
      hasLogotypeExtension: true,
    });
    expect(c.validity.status).toBe('PASS');
  });
  it('matches the organisational domain for subdomains', () => {
    expect(
      analyseCertificate(VMC, 'mail.shop.example', 'shop.example', NOW)
        .domainMatch,
    ).toBe(true);
  });
  it('fails a domain mismatch', () => {
    const c = analyseCertificate(VMC, 'other.example', 'other.example', NOW);
    expect(c.validity.status).toBe('FAIL');
    expect(c.validity.detail).toMatch(/does not list this domain/);
  });
  it('fails expired and not-yet-valid certificates', () => {
    expect(
      analyseCertificate(
        VMC,
        'shop.example',
        'shop.example',
        new Date('2040-01-01'),
      ).validity,
    ).toMatchObject({
      status: 'FAIL',
      detail: expect.stringMatching(/expired/),
    });
    expect(
      analyseCertificate(
        VMC,
        'shop.example',
        'shop.example',
        new Date('2020-01-01'),
      ).validity.status,
    ).toBe('FAIL');
  });
  it('warns when expiry is close', () => {
    const c = analyseCertificate(
      VMC,
      'shop.example',
      'shop.example',
      new Date('2036-12-01T00:00:00Z'),
    );
    expect(c.validity.status).toBe('WARNING');
  });
  it('fails a normal certificate without BIMI key usage or logotype', () => {
    const c = analyseCertificate(PLAIN, 'shop.example', 'shop.example', NOW);
    expect(c.hasBimiEku).toBe(false);
    expect(c.hasLogotypeExtension).toBe(false);
    expect(c.validity.status).toBe('FAIL');
  });
  it('handles garbage without throwing', () => {
    expect(analyseCertificate('not a cert', 'shop.example', null).parsed).toBe(
      false,
    );
    expect(
      analyseCertificate(
        '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----',
        'shop.example',
        null,
      ).parsed,
    ).toBe(false);
  });
});

describe('assessDmarcForBimi', () => {
  const a = (t: string | null, parent = false) =>
    assessDmarcForBimi(t, { fromParentDomain: parent });
  it('passes quarantine/reject at pct=100 or absent', () => {
    expect(a('v=DMARC1; p=reject').status).toBe('PASS');
    expect(a('v=DMARC1; p=quarantine; pct=100').status).toBe('PASS');
  });
  it('fails none, partial pct, sp=none and missing', () => {
    expect(a('v=DMARC1; p=none').status).toBe('FAIL');
    expect(a('v=DMARC1; p=reject; pct=50').status).toBe('FAIL');
    expect(a('v=DMARC1; p=reject; sp=none').status).toBe('FAIL');
    expect(a(null).status).toBe('FAIL');
    expect(a('v=DMARC1; rua=mailto:a@b.c').status).toBe('FAIL');
  });
  it('uses sp for subdomains inheriting the parent record', () => {
    expect(a('v=DMARC1; p=reject; sp=quarantine', true).status).toBe('PASS');
  });
});

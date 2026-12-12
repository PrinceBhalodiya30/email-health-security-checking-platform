import { BadRequestException } from '@nestjs/common';
import { normaliseBranding, validateLogoUrl } from './branding';

describe('workspace branding validation (4.4)', () => {
  it('accepts a full valid configuration and trims/uppercases', () => {
    expect(
      normaliseBranding({
        companyName: '  Acme Agency ',
        logoUrl: 'https://cdn.acme.com/logo.png',
        brandColor: '#1a2b3c',
        reportFooter: 'Prepared by Acme',
      }),
    ).toEqual({
      companyName: 'Acme Agency',
      logoUrl: 'https://cdn.acme.com/logo.png',
      brandColor: '#1A2B3C',
      reportFooter: 'Prepared by Acme',
    });
  });
  it('treats empty values as cleared', () => {
    expect(
      normaliseBranding({ companyName: '  ', logoUrl: '', brandColor: null }),
    ).toEqual({
      companyName: null,
      logoUrl: null,
      brandColor: null,
      reportFooter: null,
    });
  });
  it.each([
    'http://cdn.acme.com/a.png',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    'https://user:pw@cdn.acme.com/a.png',
    'https://localhost/a.png',
    'https://127.0.0.1/a.png',
    'https://192.168.1.5/a.png',
    'https://intranet/a.png',
    'not a url',
  ])('rejects unsafe logo url %s', (url) => {
    expect(() => validateLogoUrl(url)).toThrow(BadRequestException);
  });
  it('rejects bad colours and overlong text', () => {
    expect(() => normaliseBranding({ brandColor: 'red' })).toThrow(
      BadRequestException,
    );
    expect(() => normaliseBranding({ companyName: 'x'.repeat(81) })).toThrow(
      BadRequestException,
    );
    expect(() => normaliseBranding({ reportFooter: 'x'.repeat(501) })).toThrow(
      BadRequestException,
    );
  });
  it('strips control characters from text', () => {
    expect(normaliseBranding({ companyName: 'Ac\u0000me' }).companyName).toBe(
      'Acme',
    );
  });
});

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/unbound-method */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { SafeHttpClientService } from '../../../../infrastructure/security/safe-http-client.service';
import { SsrfBlockedError } from '../../../../infrastructure/security/ssrf-guard.service';
import { BimiChecker } from './bimi.checker';
import { BimiSubCheck } from './bimi.logic';

const VMC = readFileSync(join(__dirname, 'fixtures', 'vmc-valid.pem'), 'utf8');
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" version="1.2" baseProfile="tiny-ps" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
const CTX = { scanId: 's1', domain: 'shop.example', rulesVersion: 'v1.2.0' };
const REC =
  'v=BIMI1; l=https://cdn.shop.example/logo.svg; a=https://cdn.shop.example/vmc.pem';

function setup(opts: {
  txt: Record<string, string[][] | 'NXDOMAIN' | 'TIMEOUT'>;
  http?: Record<string, unknown>;
}) {
  const resolver = {
    resolveTxt: jest.fn((name: string) => {
      const v = opts.txt[name];
      if (v === undefined || v === 'NXDOMAIN')
        return Promise.reject(new DnsLookupError('NXDOMAIN', 'nx'));
      if (v === 'TIMEOUT')
        return Promise.reject(new DnsLookupError('TIMEOUT', 'to'));
      return Promise.resolve(v);
    }),
  } as unknown as DnsResolver;
  const http = {
    get: jest.fn((url: string) => {
      const v = opts.http?.[url];
      if (v instanceof Error) return Promise.reject(v);
      if (v === undefined) return Promise.reject(new Error('ECONNREFUSED'));
      return Promise.resolve(v);
    }),
  } as unknown as SafeHttpClientService;
  return {
    checker: new BimiChecker(resolver, http),
    resolver,
    http,
    httpGet: http.get as jest.Mock,
  };
}

const ok = (body: string, contentType: string) => ({
  statusCode: 200,
  headers: { 'content-type': contentType },
  body,
  finalUrl: '',
});
const find = (subs: BimiSubCheck[], id: string) =>
  subs.find((s) => s.id === id);
const subs = (r: { evidence: Record<string, unknown> }) =>
  r.evidence.subChecks as BimiSubCheck[];

const DMARC_OK = [['v=DMARC1; p=reject; pct=100']];

describe('BimiChecker', () => {
  it('is informational: always INFO, no recommendation, DELIVERY category, never ERROR', async () => {
    const r = await setup({
      txt: {
        'default._bimi.shop.example': 'NXDOMAIN',
        '_dmarc.shop.example': 'NXDOMAIN',
      },
    }).checker.execute(CTX);
    expect(r).toMatchObject({
      checkType: 'BIMI',
      logicalStatus: 'INFO',
      recommendationCode: null,
      errorReason: null,
      category: 'DELIVERY',
    });
    expect(r.evidence.informational).toBe(true);
  });

  it('reports "not published" while still assessing DMARC', async () => {
    const r = await setup({
      txt: {
        'default._bimi.shop.example': 'NXDOMAIN',
        '_dmarc.shop.example': DMARC_OK,
      },
    }).checker.execute(CTX);
    expect(r.evidence.readiness).toBe('not_published');
    expect(find(subs(r), 'record')?.status).toBe('WARNING');
    expect(find(subs(r), 'dmarc')?.status).toBe('PASS');
    expect(find(subs(r), 'logo_access')?.status).toBe('NOT_ASSESSED');
  });

  it('full happy path: record, logo and certificate fetched; trust is explicitly NOT assessed', async () => {
    const { checker, http } = setup({
      txt: {
        'default._bimi.shop.example': [[REC]],
        '_dmarc.shop.example': DMARC_OK,
      },
      http: {
        'https://cdn.shop.example/logo.svg': ok(SVG, 'image/svg+xml'),
        'https://cdn.shop.example/vmc.pem': ok(VMC, 'application/x-pem-file'),
      },
    });
    const r = await checker.execute(CTX);
    const s = subs(r);
    expect(find(s, 'record')?.status).toBe('PASS');
    expect(find(s, 'logo_access')?.status).toBe('PASS');
    expect(find(s, 'logo_format')?.status).toBe('PASS');
    expect(find(s, 'certificate_validity')?.status).toBe('PASS');
    expect(find(s, 'certificate_trust')?.status).toBe('NOT_ASSESSED');
    expect(find(s, 'logo_certificate_match')?.status).toBe('NOT_ASSESSED');
    expect(find(s, 'dmarc')?.status).toBe('PASS');
    expect(r.evidence.readiness).toBe('no_issues_found');
    expect(r.explanation).toMatch(/does not affect your score/);
    expect(r.explanation).toMatch(/trust was not verified/);
    // every fetch uses the SSRF-safe client with limits
    expect(
      (http.get as jest.Mock).mock.calls.every(
        (c) => c[1].maxResponseBytes > 0 && c[1].timeoutMs <= 5000,
      ),
    ).toBe(true);
  });

  it('handles logo problems: 404, wrong type, oversize, blocked URL, timeout', async () => {
    const run = async (resp: unknown) => {
      const { checker } = setup({
        txt: {
          'default._bimi.shop.example': [
            ['v=BIMI1; l=https://cdn.shop.example/logo.svg'],
          ],
          '_dmarc.shop.example': DMARC_OK,
        },
        http: { 'https://cdn.shop.example/logo.svg': resp },
      });
      return subs(await checker.execute(CTX));
    };
    expect(
      find(
        await run({ ...ok('nope', 'text/html'), statusCode: 404 }),
        'logo_access',
      )?.status,
    ).toBe('FAIL');
    expect(find(await run(ok(SVG, 'text/plain')), 'logo_access')?.status).toBe(
      'WARNING',
    );
    expect(
      find(
        await run(ok(SVG + ' '.repeat(40_000), 'image/svg+xml')),
        'logo_access',
      )?.detail,
    ).toMatch(/32 KB/);
    expect(
      find(
        await run(new SsrfBlockedError('Host resolves to a private address')),
        'logo_access',
      )?.status,
    ).toBe('FAIL');
    expect(
      find(
        await run(new SsrfBlockedError('Response exceeded maximum byte limit')),
        'logo_access',
      )?.status,
    ).toBe('WARNING');
    const timeout = await run(new Error('HTTP request timed out'));
    expect(find(timeout, 'logo_access')?.status).toBe('NOT_ASSESSED');
    expect(find(timeout, 'logo_format')?.status).toBe('NOT_ASSESSED');
  });

  it('never leaks internal error text into results', async () => {
    const { checker } = setup({
      txt: {
        'default._bimi.shop.example': [
          ['v=BIMI1; l=https://cdn.shop.example/logo.svg'],
        ],
        '_dmarc.shop.example': DMARC_OK,
      },
      http: {
        'https://cdn.shop.example/logo.svg': new SsrfBlockedError(
          'resolved to 10.0.0.5 internal-host',
        ),
      },
    });
    expect(JSON.stringify(await checker.execute(CTX))).not.toMatch(
      /10\.0\.0\.5|internal-host/,
    );
  });

  it('missing certificate is a warning, not a failure; declined record skips fetching', async () => {
    const a = await setup({
      txt: {
        'default._bimi.shop.example': [
          ['v=BIMI1; l=https://cdn.shop.example/logo.svg'],
        ],
        '_dmarc.shop.example': DMARC_OK,
      },
      http: { 'https://cdn.shop.example/logo.svg': ok(SVG, 'image/svg+xml') },
    }).checker.execute(CTX);
    expect(find(subs(a), 'certificate_present')?.status).toBe('WARNING');
    const b = setup({
      txt: {
        'default._bimi.shop.example': [['v=BIMI1; l=;']],
        '_dmarc.shop.example': DMARC_OK,
      },
    });
    const rb = await b.checker.execute(CTX);
    expect(rb.evidence.readiness).toBe('declined');
    expect(b.httpGet).not.toHaveBeenCalled();
  });

  it('DMARC p=none makes BIMI "issues found" without changing the INFO status', async () => {
    const r = await setup({
      txt: {
        'default._bimi.shop.example': [['v=BIMI1; l=;']],
        '_dmarc.shop.example': [['v=DMARC1; p=none']],
      },
    }).checker.execute(CTX);
    expect(find(subs(r), 'dmarc')?.status).toBe('FAIL');
    expect(r.logicalStatus).toBe('INFO');
  });

  it('DNS errors become NOT_ASSESSED sub-checks, never ERROR', async () => {
    const r = await setup({
      txt: {
        'default._bimi.shop.example': 'TIMEOUT',
        '_dmarc.shop.example': 'TIMEOUT',
      },
    }).checker.execute(CTX);
    expect(r.logicalStatus).toBe('INFO');
    expect(find(subs(r), 'record')?.status).toBe('NOT_ASSESSED');
    expect(find(subs(r), 'dmarc')?.status).toBe('NOT_ASSESSED');
    expect(r.errorReason).toBeNull();
  });

  it('flags duplicate and malformed records', async () => {
    const dup = await setup({
      txt: {
        'default._bimi.shop.example': [[REC], [REC]],
        '_dmarc.shop.example': DMARC_OK,
      },
    }).checker.execute(CTX);
    expect(find(subs(dup), 'record')?.status).toBe('FAIL');
    const bad = await setup({
      txt: {
        'default._bimi.shop.example': [['v=BIMI1; l=http://insecure/logo.svg']],
        '_dmarc.shop.example': DMARC_OK,
      },
    }).checker.execute(CTX);
    expect(find(subs(bad), 'record')?.status).toBe('FAIL');
  });

  it('falls back to the organisational domain for subdomains', async () => {
    const r = await setup({
      txt: {
        'default._bimi.mail.shop.example': 'NXDOMAIN',
        'default._bimi.shop.example': [['v=BIMI1; l=;']],
        '_dmarc.mail.shop.example': 'NXDOMAIN',
        '_dmarc.shop.example': DMARC_OK,
      },
    }).checker.execute({ ...CTX, domain: 'mail.shop.example' });
    expect(r.evidence.fallbackUsed).toBe(true);
    expect(r.evidence.readiness).toBe('declined');
  });
});

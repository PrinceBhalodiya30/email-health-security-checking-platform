/**
 * FIXTURE-BASED verification. These tests run the real probe code against
 * controlled local TCP/TLS servers (loopback, a committed self-signed test
 * certificate). They prove protocol handling, classification and the
 * SKIPPED-not-FAIL rule; they do not prove behaviour against third-party mail
 * servers or websites.
 */
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as path from 'node:path';
import * as tls from 'node:tls';
import { probeMxStartTls, summariseMxProbes } from './mx-starttls.probe';
import {
  evaluateHsts,
  evaluateRedirect,
  parseHsts,
  parseHttpHead,
  probeWebsiteHttps,
} from './website-https.probe';

const FIXTURES = path.join(__dirname, '../../../../../test/fixtures');
const key = fs.readFileSync(path.join(FIXTURES, 'test-selfsigned.key'));
const cert = fs.readFileSync(path.join(FIXTURES, 'test-selfsigned.crt'));
const loopback = () => Promise.resolve(['127.0.0.1']);

type SmtpMode =
  | 'starttls'
  | 'no-starttls'
  | 'blocked-banner'
  | 'silent'
  | 'bad-handshake'
  | 'starttls-refused'
  | 'tls11'
  | 'stall-handshake';

function startSmtp(
  mode: SmtpMode,
): Promise<{ port: number; close: () => void; commands: string[] }> {
  const commands: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    if (mode === 'silent') return;
    if (mode === 'blocked-banner') {
      socket.write('554 5.7.1 Service unavailable; client blocked\r\n');
      socket.end();
      return;
    }
    socket.write('220 mx.fixture.test ESMTP fixture\r\n');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let idx: number;
      while ((idx = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        commands.push(line);
        if (/^EHLO/i.test(line)) {
          socket.write(
            mode === 'no-starttls'
              ? '250-mx.fixture.test\r\n250 SIZE 1000\r\n'
              : '250-mx.fixture.test\r\n250-SIZE 1000\r\n250 STARTTLS\r\n',
          );
        } else if (/^STARTTLS/i.test(line)) {
          if (mode === 'starttls-refused') {
            socket.write('454 4.7.0 TLS not available\r\n');
            continue;
          }
          socket.write('220 Ready to start TLS\r\n');
          socket.removeAllListeners('data');
          if (mode === 'stall-handshake') return;
          if (mode === 'bad-handshake') {
            setTimeout(
              () => socket.write('this is not a tls server hello\r\n'),
              100,
            );
            return;
          }
          const secure = new tls.TLSSocket(socket, {
            isServer: true,
            key,
            cert,
            ...(mode === 'tls11'
              ? {
                  minVersion: 'TLSv1' as const,
                  maxVersion: 'TLSv1.1' as const,
                  ciphers: 'DEFAULT:@SECLEVEL=0',
                }
              : {}),
          });
          secure.on('error', () => undefined);
          secure.on('data', (d: Buffer) =>
            commands.push(`[tls] ${d.toString().trim()}`),
          );
        } else if (/^QUIT/i.test(line)) {
          socket.write('221 bye\r\n');
          socket.end();
        }
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        commands,
        close: () => {
          sockets.forEach((s) => s.destroy());
          server.close();
        },
      }),
    ),
  );
}

describe('probeMxStartTls (fixture servers)', () => {
  const probe = (port: number) =>
    probeMxStartTls('mx.fixture.test', {
      port,
      resolveHost: loopback,
      connectTimeoutMs: 800,
      stepTimeoutMs: 1500,
    });

  it('negotiates STARTTLS, reports TLS version and flags an untrusted certificate as WARNING', async () => {
    const smtp = await startSmtp('starttls');
    try {
      const result = await probe(smtp.port);
      expect(result.startTlsOffered).toBe(true);
      expect(['TLSv1.2', 'TLSv1.3']).toContain(result.tlsVersion);
      expect(result.certificate?.subject).toBe('mx.fixture.test');
      expect(result.certificate?.trusted).toBe(false);
      expect(result.status).toBe('WARNING');
      expect(result.detail).toContain('not publicly trusted');
      // Polite and non-disruptive: no MAIL FROM / RCPT / DATA is ever sent.
      expect(smtp.commands.some((c) => /^(MAIL|RCPT|DATA)/i.test(c))).toBe(
        false,
      );
    } finally {
      smtp.close();
    }
  });

  it('reports a server that does not advertise STARTTLS as WARNING', async () => {
    const smtp = await startSmtp('no-starttls');
    try {
      const result = await probe(smtp.port);
      expect(result.startTlsOffered).toBe(false);
      expect(result.status).toBe('WARNING');
    } finally {
      smtp.close();
    }
  });

  it('reports a failed handshake after STARTTLS as FAIL', async () => {
    const smtp = await startSmtp('bad-handshake');
    try {
      const result = await probe(smtp.port);
      expect(result.status).toBe('FAIL');
      expect(result.detail).toContain('handshake failed');
    } finally {
      smtp.close();
    }
  });

  it('reports a refused STARTTLS command as FAIL', async () => {
    const smtp = await startSmtp('starttls-refused');
    try {
      expect((await probe(smtp.port)).status).toBe('FAIL');
    } finally {
      smtp.close();
    }
  });

  it('flags a legacy TLS 1.0/1.1 negotiation', async () => {
    const smtp = await startSmtp('tls11');
    try {
      const result = await probe(smtp.port);
      if (result.status === 'SKIPPED' || result.status === 'FAIL') {
        // Some OpenSSL builds cannot speak TLS 1.1 at all; then the probe must
        // not claim a pass.
        expect(result.status).not.toBe('PASS');
        return;
      }
      expect(['TLSv1', 'TLSv1.1']).toContain(result.tlsVersion);
      expect(result.status).toBe('WARNING');
      expect(result.detail).toContain('TLS 1.2 or newer');
    } finally {
      smtp.close();
    }
  });

  it('SKIPS (not FAIL) when the port is closed', async () => {
    const closed = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const port = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(port));
      });
    });
    const result = await probe(closed);
    expect(result.status).toBe('SKIPPED');
    expect(result.skippedReason).toContain('Could not connect');
  });

  it('SKIPS (not FAIL) when the server never greets (egress filtering)', async () => {
    const smtp = await startSmtp('silent');
    try {
      const result = await probe(smtp.port);
      expect(result.status).toBe('SKIPPED');
      expect(result.skippedReason).toContain('No SMTP greeting');
    } finally {
      smtp.close();
    }
  });

  it('SKIPS (not FAIL) when the greeting is a policy block (554)', async () => {
    const smtp = await startSmtp('blocked-banner');
    try {
      const result = await probe(smtp.port);
      expect(result.status).toBe('SKIPPED');
      expect(result.skippedReason).toContain('554');
    } finally {
      smtp.close();
    }
  });

  it('SKIPS hosts that resolve to non-public addresses by default (SSRF guard)', async () => {
    const result = await probeMxStartTls('localhost', {
      connectTimeoutMs: 500,
    });
    expect(result.status).toBe('SKIPPED');
    expect(result.skippedReason).toContain('safely resolved');
  });

  it('summarises: all skipped is SKIPPED, never PASS or FAIL', () => {
    const skipped = {
      host: 'a',
      status: 'SKIPPED' as const,
      detail: '',
      skippedReason: 'x',
      startTlsOffered: null,
      tlsVersion: null,
      cipher: null,
      certificate: null,
    };
    expect(summariseMxProbes([skipped, skipped]).overall).toBe('SKIPPED');
    expect(
      summariseMxProbes([skipped, { ...skipped, status: 'PASS' }]).overall,
    ).toBe('PASS');
    expect(
      summariseMxProbes([
        { ...skipped, status: 'FAIL' },
        { ...skipped, status: 'PASS' },
      ]).overall,
    ).toBe('FAIL');
  });
});

describe('probeMxStartTls acceptance matrix (fixture servers, trusted-CA seam)', () => {
  const base = (port: number) => ({
    port,
    resolveHost: loopback,
    connectTimeoutMs: 800,
    stepTimeoutMs: 1200,
  });

  it('SUCCESSFUL handshake: trusted cert + TLS 1.2/1.3 + STARTTLS is the only PASS', async () => {
    const smtp = await startSmtp('starttls');
    try {
      const result = await probeMxStartTls('mx.fixture.test', {
        ...base(smtp.port),
        ca: cert,
      });
      expect(result.status).toBe('PASS');
      expect(result.startTlsOffered).toBe(true);
      expect(['TLSv1.2', 'TLSv1.3']).toContain(result.tlsVersion);
      expect(result.certificate?.trusted).toBe(true);
      expect(result.certificate?.daysRemaining).toBeGreaterThan(30);
    } finally {
      smtp.close();
    }
  });

  it('INVALID certificate (hostname mismatch) never passes', async () => {
    const smtp = await startSmtp('starttls');
    try {
      const result = await probeMxStartTls('other-host.fixture.test', {
        ...base(smtp.port),
        ca: cert,
      });
      expect(result.status).not.toBe('PASS');
      expect(result.certificate?.trusted).toBe(false);
      expect(result.detail).toContain('not publicly trusted');
    } finally {
      smtp.close();
    }
  });

  it('INVALID certificate (untrusted issuer) never passes', async () => {
    const smtp = await startSmtp('starttls');
    try {
      const result = await probeMxStartTls('mx.fixture.test', base(smtp.port));
      expect(result.status).toBe('WARNING');
      expect(result.certificate?.trusted).toBe(false);
    } finally {
      smtp.close();
    }
  });

  it('EXPIRED certificate is a FAIL (clock moved past notAfter)', async () => {
    const smtp = await startSmtp('starttls');
    try {
      const result = await probeMxStartTls('mx.fixture.test', {
        ...base(smtp.port),
        ca: cert,
        now: () => new Date(Date.now() + 20 * 365 * 86_400_000),
      });
      expect(result.status).toBe('FAIL');
      expect(result.detail).toContain('expired');
      expect(result.certificate?.daysRemaining).toBeLessThan(0);
    } finally {
      smtp.close();
    }
  });

  it('certificate close to expiry is a WARNING, not a PASS', async () => {
    const smtp = await startSmtp('starttls');
    try {
      const probeNow = await probeMxStartTls('mx.fixture.test', {
        ...base(smtp.port),
        ca: cert,
      });
      const days = probeNow.certificate?.daysRemaining ?? 0;
      const result = await probeMxStartTls('mx.fixture.test', {
        ...base(smtp.port),
        ca: cert,
        now: () => new Date(Date.now() + (days - 5) * 86_400_000),
      });
      expect(result.status).toBe('WARNING');
      expect(result.detail).toMatch(/expires in/i);
    } finally {
      smtp.close();
    }
  });

  it('UNSUPPORTED / legacy TLS (server only speaks TLS 1.0-1.1) is never a PASS and never a false SKIPPED', async () => {
    const smtp = await startSmtp('tls11');
    try {
      const result = await probeMxStartTls('mx.fixture.test', {
        ...base(smtp.port),
        ca: cert,
      });
      expect(result.status).not.toBe('PASS');
      expect(result.status).not.toBe('SKIPPED');
      if (result.tlsVersion) {
        expect(['TLSv1', 'TLSv1.1']).toContain(result.tlsVersion);
        expect(result.detail).toContain('TLS 1.2 or newer');
      } else {
        // This Node/OpenSSL build cannot speak TLS 1.0/1.1: reported as a failed handshake.
        expect(result.status).toBe('FAIL');
        expect(result.detail).toContain('handshake failed');
      }
    } finally {
      smtp.close();
    }
  });

  it('TIMEOUT before the banner is SKIPPED (blocked egress), not FAIL', async () => {
    const smtp = await startSmtp('silent');
    try {
      const started = Date.now();
      const result = await probeMxStartTls('mx.fixture.test', base(smtp.port));
      expect(result.status).toBe('SKIPPED');
      expect(result.skippedReason).toBeTruthy();
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      smtp.close();
    }
  });

  it('a stalled TLS handshake after "220 Ready" is bounded by the step timeout and is not a PASS', async () => {
    const smtp = await startSmtp('stall-handshake');
    try {
      const started = Date.now();
      const result = await probeMxStartTls('mx.fixture.test', base(smtp.port));
      expect(result.status).toBe('FAIL');
      expect(result.detail).toContain('timed out');
      expect(Date.now() - started).toBeLessThan(4_000);
    } finally {
      smtp.close();
    }
  });

  it('BLOCKED port (nothing listening) is SKIPPED, not FAIL', async () => {
    const closed = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const port = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(port));
      });
    });
    const result = await probeMxStartTls('mx.fixture.test', base(closed));
    expect(result.status).toBe('SKIPPED');
  });

  it('aggregation: one PASS host + one SKIPPED host never produces FAIL, and all-SKIPPED is never PASS', () => {
    const mk = (status: 'PASS' | 'SKIPPED' | 'WARNING' | 'FAIL') =>
      ({
        host: 'h',
        port: 25,
        status,
        startTlsOffered: null,
        tlsVersion: null,
        cipher: null,
        certificate: null,
        detail: '',
        skippedReason: status === 'SKIPPED' ? 'blocked' : null,
      }) as unknown as Parameters<typeof summariseMxProbes>[0][number];
    expect(summariseMxProbes([mk('SKIPPED'), mk('SKIPPED')]).overall).toBe(
      'SKIPPED',
    );
    expect(summariseMxProbes([mk('PASS'), mk('SKIPPED')]).overall).not.toBe(
      'FAIL',
    );
    expect(summariseMxProbes([mk('PASS'), mk('FAIL')]).overall).toBe('FAIL');
  });
});

describe('website HTTPS parsing and evaluation', () => {
  it('parses HSTS directives', () => {
    expect(parseHsts('max-age=31536000; includeSubDomains; preload')).toEqual({
      maxAgeSeconds: 31536000,
      includeSubDomains: true,
      preload: true,
    });
    expect(parseHsts('includeSubDomains').maxAgeSeconds).toBeNull();
  });

  it('grades HSTS: missing, zero, short, strong, untrusted cert', () => {
    expect(evaluateHsts(null, true).status).toBe('WARNING');
    expect(evaluateHsts('max-age=0', true).status).toBe('WARNING');
    expect(evaluateHsts('max-age=300', true).status).toBe('WARNING');
    expect(evaluateHsts('max-age=31536000', true).status).toBe('PASS');
    expect(evaluateHsts('max-age=31536000', false).status).toBe('WARNING');
    expect(evaluateHsts('garbage', true).status).toBe('WARNING');
  });

  it('grades the HTTP redirect', () => {
    expect(
      evaluateRedirect('example.com', {
        statusCode: 301,
        headers: { location: 'https://example.com/' },
      }),
    ).toMatchObject({ status: 'PASS', permanent: true });
    expect(
      evaluateRedirect('example.com', {
        statusCode: 302,
        headers: { location: '/shop' },
      }).status,
    ).toBe('WARNING');
    expect(
      evaluateRedirect('example.com', { statusCode: 200, headers: {} }).status,
    ).toBe('WARNING');
    expect(
      parseHttpHead('HTTP/1.1 301 Moved\r\nLocation: https://x/\r\n\r\n')
        ?.statusCode,
    ).toBe(301);
    expect(parseHttpHead('garbage')).toBeNull();
  });

  it('does not claim "no redirect" when the server blocks or errors (WAF 403, 429, 503)', () => {
    for (const statusCode of [403, 429, 503]) {
      const result = evaluateRedirect('example.com', {
        statusCode,
        headers: {},
      });
      expect(result.status).toBe('NOT_ASSESSED');
      expect(result.httpStatus).toBe(statusCode);
    }
    // a plain 404/200 with no redirect is still a genuine WARNING
    expect(
      evaluateRedirect('example.com', { statusCode: 404, headers: {} }).status,
    ).toBe('WARNING');
  });

  it('treats a redirect to http:// (or a relative path) as not-HTTPS, and a different https host as a redirect with the target shown', () => {
    expect(
      evaluateRedirect('example.com', {
        statusCode: 301,
        headers: { location: 'http://www.example.com/' },
      }).status,
    ).toBe('WARNING');
    const other = evaluateRedirect('example.com', {
      statusCode: 308,
      headers: { location: 'https://www.example.com/' },
    });
    expect(other.status).toBe('PASS');
    expect(other.detail).toContain('https://www.example.com');
  });

  it('HSTS: PASS only for a trusted certificate with max-age >= 6 months; includeSubDomains/preload are reported, not required', () => {
    const strong = evaluateHsts('max-age=31536000', true);
    expect(strong.status).toBe('PASS');
    expect(strong.includeSubDomains).toBe(false);
    expect(
      evaluateHsts('max-age=15552000; includeSubDomains; preload', true).status,
    ).toBe('PASS');
    expect(evaluateHsts('max-age=15551999', true).status).toBe('WARNING');
    expect(evaluateHsts('max-age=31536000', false).status).toBe('WARNING');
    expect(evaluateHsts('includeSubDomains', true).status).toBe('WARNING');
    expect(evaluateHsts(null, true).status).toBe('WARNING');
  });
});

describe('probeWebsiteHttps (fixture servers)', () => {
  function startHttp(
    handler: http.RequestListener,
  ): Promise<{ port: number; close: () => void }> {
    const server = http.createServer(handler);
    return new Promise((resolve) =>
      server.listen(0, '127.0.0.1', () =>
        resolve({
          port: (server.address() as net.AddressInfo).port,
          close: () => {
            server.closeAllConnections();
            server.close();
          },
        }),
      ),
    );
  }
  function startHttps(
    handler: http.RequestListener,
  ): Promise<{ port: number; close: () => void }> {
    const server = https.createServer({ key, cert }, handler);
    return new Promise((resolve) =>
      server.listen(0, '127.0.0.1', () =>
        resolve({
          port: (server.address() as net.AddressInfo).port,
          close: () => {
            server.closeAllConnections();
            server.close();
          },
        }),
      ),
    );
  }

  it('reports redirect PASS, HSTS PASS and an untrusted self-signed certificate as FAIL', async () => {
    const web = await startHttp((_req, res) => {
      res.writeHead(301, { Location: 'https://shop.fixture.test/' });
      res.end();
    });
    const secure = await startHttps((_req, res) => {
      res.writeHead(200, {
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      });
      res.end('ok');
    });
    try {
      const result = await probeWebsiteHttps('shop.fixture.test', {
        httpPort: web.port,
        httpsPort: secure.port,
        resolveHost: loopback,
        timeoutMs: 1500,
      });
      expect(result.reachable).toBe(true);
      expect(result.redirect.status).toBe('PASS');
      expect(result.redirect.permanent).toBe(true);
      expect(result.hsts.present).toBe(true);
      expect(result.certificate.status).toBe('FAIL');
      expect(result.certificate.trusted).toBe(false);
      expect(result.certificate.selfSigned).toBe(true);
      // HSTS on an untrusted cert is ignored by browsers, so it is a WARNING.
      expect(result.hsts.status).toBe('WARNING');
      expect(result.certificate.daysRemaining).toBeGreaterThan(30);
    } finally {
      web.close();
      secure.close();
    }
  });

  it('warns when HTTP is served without redirect and HSTS is missing', async () => {
    const web = await startHttp((_req, res) => {
      res.writeHead(200);
      res.end('plain');
    });
    const secure = await startHttps((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    try {
      const result = await probeWebsiteHttps('shop.fixture.test', {
        httpPort: web.port,
        httpsPort: secure.port,
        resolveHost: loopback,
        timeoutMs: 1500,
      });
      expect(result.redirect.status).toBe('WARNING');
      expect(result.hsts.status).toBe('WARNING');
      expect(result.hsts.present).toBe(false);
    } finally {
      web.close();
      secure.close();
    }
  });

  it('is NOT_ASSESSED when nothing answers, and refuses non-public targets by default', async () => {
    const result = await probeWebsiteHttps('localhost', { timeoutMs: 500 });
    expect(result.reachable).toBe(false);
    expect(result.certificate.status).toBe('NOT_ASSESSED');
    expect(result.redirect.status).toBe('NOT_ASSESSED');
    expect(result.hsts.status).toBe('NOT_ASSESSED');
  });
});

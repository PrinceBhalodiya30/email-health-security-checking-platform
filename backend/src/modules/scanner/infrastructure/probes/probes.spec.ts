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
  | 'tls11';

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
          secure.on('data', (d) =>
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

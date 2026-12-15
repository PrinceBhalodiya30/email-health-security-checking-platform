import { analyzeHeaders, buildReportJson, buildReportText } from '@/features/tools/header-analyzer/analyze';
import { MAX_INPUT_CHARS, parseHeaders } from '@/features/tools/header-analyzer/parse';
import { computeAlignment } from '@/features/tools/header-analyzer/auth';

const GOOD = [
  'Received: from mx.google.com (mx.google.com [209.85.1.1])',
  '\tby mail.shop.example with ESMTPS; Tue, 1 Jan 2030 10:00:30 +0000',
  'Received: from smtp.shop.example (smtp.shop.example [203.0.113.5])',
  ' by mx.google.com with SMTP; Tue, 1 Jan 2030 10:00:05 +0000 (UTC)',
  'Received: from app.shop.example by smtp.shop.example with ESMTP; Tue, 1 Jan 2030 10:00:00 +0000',
  'Authentication-Results: mail.shop.example;',
  ' spf=pass (sender ok) smtp.mailfrom=bounce.shop.example;',
  ' dkim=pass header.d=shop.example header.s=sel1;',
  ' dmarc=pass header.from=shop.example',
  'DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=shop.example; s=sel1;',
  ' h=from:to:subject:date; bh=abc=; b=SECRETSIGNATURE==',
  'From: "Shop" <orders@shop.example>',
  'Return-Path: <bounce@bounce.shop.example>',
  'Date: Tue, 1 Jan 2030 10:00:00 +0000',
  'Message-ID: <1@shop.example>',
].join('\r\n');

const codes = (s: string) => analyzeHeaders(s).warnings.map((w) => w.code);

describe('parseHeaders', () => {
  it('unfolds continuation lines and ignores the body', () => {
    const p = parseHeaders('Subject: hello\r\n world\r\nFrom: a@b.com\r\n\r\nbody text');
    expect(p.headers[0].value).toBe('hello world');
    expect(p.bodyIgnored).toBe(true);
  });
  it('counts malformed lines and never throws on garbage', () => {
    const p = parseHeaders('garbage line\n:novalue\nGood: yes\n\u0000\u0007binary');
    expect(p.malformedLines).toBeGreaterThan(0);
    expect(p.headers.some((h) => h.name === 'Good')).toBe(true);
  });
  it('enforces the input size limit', () => {
    const p = parseHeaders('X-A: ' + 'a'.repeat(MAX_INPUT_CHARS * 2));
    expect(p.truncated).toBe(true);
  });
  it('handles a very large header block quickly', () => {
    const big = Array.from({ length: 5000 }, (_, i) => `X-H${i}: v${i}`).join('\n');
    const t = Date.now();
    analyzeHeaders(big);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe('analyzeHeaders', () => {
  it('reads reported SPF/DKIM/DMARC and alignment', () => {
    const a = analyzeHeaders(GOOD);
    expect(a.ok).toBe(true);
    expect(a.spf).toMatchObject({ reportedResult: 'pass', domain: 'bounce.shop.example', alignment: 'relaxed' });
    expect(a.dkim.signatures[0]).toMatchObject({ domain: 'shop.example', reportedResult: 'pass', alignment: 'strict', signsFrom: true });
    expect(a.dmarc).toMatchObject({ reportedResult: 'pass', calculated: 'would-pass' });
    expect(codes(GOOD)).not.toContain('dmarc-inconsistent');
  });
  it('orders hops oldest first and computes delays', () => {
    const a = analyzeHeaders(GOOD);
    expect(a.hops).toHaveLength(3);
    expect(a.hops[0].from).toBe('app.shop.example');
    expect(a.hops[1].delaySeconds).toBe(5);
    expect(a.hops[2].delaySeconds).toBe(25);
    expect(a.totalDelaySeconds).toBe(30);
    expect(a.hops[1].ips).toContain('203.0.113.5');
  });
  it('does not assume a claimed DMARC pass is true', () => {
    const forged = [
      'Authentication-Results: x.example; dmarc=pass header.from=shop.example; spf=fail smtp.mailfrom=evil.test; dkim=none',
      'From: a@shop.example',
      'Received: from a by b; Tue, 1 Jan 2030 10:00:00 +0000',
    ].join('\n');
    const a = analyzeHeaders(forged);
    expect(a.dmarc.calculated).toBe('would-fail');
    expect(codes(forged)).toContain('dmarc-inconsistent');
  });
  it('flags DKIM pass reported without any matching signature', () => {
    const h = 'Authentication-Results: x; dkim=pass header.d=shop.example\nFrom: a@shop.example\nReceived: from a by b; Tue, 1 Jan 2030 10:00:00 +0000';
    expect(codes(h)).toContain('dkim-pass-no-signature');
  });
  it('flags look-alike display names, multiple From and Reply-To mismatch', () => {
    const h = 'From: "paypal.com Support" <x@evil.test>\nFrom: y@evil.test\nReply-To: r@other.test\nReceived: from a by b; Tue, 1 Jan 2030 10:00:00 +0000';
    const c = codes(h);
    expect(c).toEqual(expect.arrayContaining(['display-name-domain', 'multiple-from', 'reply-to-differs']));
  });
  it('flags multiple authserv-ids, control chars, clock skew', () => {
    const h = [
      'Authentication-Results: a.example; spf=pass smtp.mailfrom=s.com',
      'Authentication-Results: b.example; spf=pass smtp.mailfrom=s.com',
      'Received: from x by y; Tue, 1 Jan 2030 10:00:00 +0000',
      'Received: from p by q; Tue, 1 Jan 2030 10:10:00 +0000',
      'From: a@s.com\u0001',
    ].join('\n');
    const c = codes(h);
    expect(c).toEqual(expect.arrayContaining(['multiple-authserv', 'control-chars', 'clock-skew']));
  });
  it('warns on missing headers and handles empty / non-header input', () => {
    expect(codes('')).toContain('empty');
    expect(codes('this is not an email')).toContain('no-headers');
    const c = codes('Subject: x\nTo: y@z.com\nX-A: b');
    expect(c).toEqual(expect.arrayContaining(['no-from', 'no-auth-results', 'no-received', 'no-dkim-signature']));
  });
  it('reports unreadable Received timestamps', () => {
    const h = 'Received: from a by b; not a date\nFrom: a@b.com\nTo: c@d.com';
    expect(codes(h)).toContain('received-no-time');
  });
  it('keeps the report free of raw headers and signature material', () => {
    const a = analyzeHeaders(GOOD);
    expect(buildReportText(a)).not.toContain('SECRETSIGNATURE');
    expect(buildReportJson(a)).not.toContain('SECRETSIGNATURE');
    expect(buildReportText(a)).toContain('REPORTED');
  });
  it('computes alignment strict/relaxed/none/unknown', () => {
    expect(computeAlignment('a.example.co.uk', 'a.example.co.uk')).toBe('strict');
    expect(computeAlignment('a.example.co.uk', 'mail.example.co.uk')).toBe('relaxed');
    expect(computeAlignment('example.com', 'other.com')).toBe('none');
    expect(computeAlignment('example.com', null)).toBe('unknown');
  });
});

describe('strict vs relaxed DMARC alignment', () => {
  it('shows relaxed pass but strict fail when only a subdomain aligns', () => {
    const h = [
      'Authentication-Results: mx.example; spf=pass smtp.mailfrom=bounce.shop.example; dmarc=pass header.from=shop.example',
      'From: a@shop.example',
      'Received: from a by b; Tue, 1 Jan 2030 10:00:00 +0000',
    ].join('\n');
    const a = analyzeHeaders(h);
    expect(a.dmarc.calculated).toBe('would-pass');
    expect(a.dmarc.calculatedStrict).toBe('would-fail');
    expect(a.dmarc.explanation).toMatch(/adkim=s or aspf=s/);
  });
  it('passes both modes when the domains match exactly', () => {
    const a = analyzeHeaders(GOOD);
    expect(a.dmarc.calculatedStrict).toBe('would-pass');
    expect(a.dmarc.passPathsStrict).toContain('DKIM');
  });
});

describe('Received header formats', () => {
  const chain = (...r: string[]) => analyzeHeaders([...r.map((x) => `Received: ${x}`), 'From: a@b.com', 'To: c@d.com'].join('\n'));
  it('reads Exchange-style bare IPs in parentheses and bracketed IPv6', () => {
    const a = chain(
      'from EX1.corp.example (10.1.2.3) by EX2.corp.example (10.1.2.4) with Microsoft SMTP Server; Tue, 1 Jan 2030 10:00:05 +0000',
      'from mail.x.test (mail.x.test [IPv6:2001:db8::5]) by mx.y.test with ESMTP; Tue, 1 Jan 2030 10:00:00 +0000',
    );
    expect(a.hops[0].ips).toContain('2001:db8::5');
    expect(a.hops[1].ips).toContain('10.1.2.3');
    expect(a.hops[1].delaySeconds).toBe(5);
  });
  it('does not mistake Gmail internal ids for IP addresses', () => {
    const a = chain('by 2002:a05:6a20:1234:b0:1 with SMTP id abc; Tue, 1 Jan 2030 10:00:00 -0800 (PST)');
    expect(a.hops[0].ips).toEqual([]);
    expect(a.hops[0].by).toBe('2002:a05:6a20:1234:b0:1');
  });
  it('finds the date when extra text follows it', () => {
    const a = chain('from a by b with SMTP; Tue, 1 Jan 2030 10:00:00 +0000; extra trailing note');
    expect(a.hops[0].timestamp?.toISOString()).toBe('2030-01-01T10:00:00.000Z');
  });
  it('warns when a Received header cannot be recognised', () => {
    expect(chain('something completely different').warnings.map((w) => w.code)).toContain('received-unrecognised');
  });
});

describe('size limits', () => {
  it('accepts a realistic large header block (400 KB) without truncating', () => {
    const big = Array.from({ length: 900 }, (_, i) => `X-Pad-${i}: ${'v'.repeat(400)}`).join('\n') + '\nFrom: a@b.com';
    expect(parseHeaders(big).truncated).toBe(false);
  });
  it('tells the user how to recover when truncated', () => {
    const w = analyzeHeaders(Array.from({ length: 1500 }, (_, i) => `X-${i}: v`).join('\n')).warnings.find((x) => x.code === 'truncated');
    expect(w?.message).toMatch(/Remove the message body/);
  });
});

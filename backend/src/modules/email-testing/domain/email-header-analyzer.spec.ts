import {
  analyzeEmailHeaders,
  extractDomainFromAddress,
  isDomainAligned,
  parseRawHeaders,
} from './email-header-analyzer';

describe('email-header-analyzer', () => {
  it('extracts domains and checks relaxed alignment', () => {
    expect(extractDomainFromAddress('Shop <orders@mail.shop.example>')).toBe(
      'mail.shop.example',
    );
    expect(isDomainAligned('shop.example', 'mail.shop.example')).toBe(true);
    expect(isDomainAligned('shop.example', 'evil.example')).toBe(false);
  });

  it('parses folded raw headers and produces strong pass score for aligned auth', () => {
    const raw = [
      'From: Shop <orders@shop.example>',
      'Return-Path: <bounce@mail.shop.example>',
      'Authentication-Results: mx.google.com;',
      '  spf=pass smtp.mailfrom=mail.shop.example;',
      '  dkim=pass header.d=shop.example header.s=s1;',
      '  dmarc=pass',
      'Received: from mail.shop.example ([203.0.113.10]) by inbound.postmarkapp.com with ESMTPS; Mon, 21 Dec 2026 10:00:00 +0000',
      'List-Unsubscribe: <mailto:unsub@shop.example>',
    ].join('\r\n');

    const headers = parseRawHeaders(raw);
    const result = analyzeEmailHeaders(headers);

    expect(result.spfAuth).toBe('pass');
    expect(result.dkimAuth).toBe('pass');
    expect(result.dkimSelector).toBe('s1');
    expect(result.dmarcAuth).toBe('pass');
    expect(result.dmarcAlignment.dmarcAligned).toBe(true);
    expect(result.sendingIp).toBe('203.0.113.10');
    expect(result.hasListUnsubscribe).toBe(true);
    expect(result.score).toBe(100);
  });

  it('parses real Postmark headers without Authentication-Results and flags domain mismatch', () => {
    const result = analyzeEmailHeaders(
      [
        { name: 'From', value: 'Shop Owner <owner@gmail.com>' },
        {
          name: 'Received-SPF',
          value:
            'pass (gmail.com: ok) receiver=p-pm-inboundg05a; envelope-from="owner@gmail.com"; client-ip=209.85.219.47',
        },
        {
          name: 'DKIM-Signature',
          value: 'v=1; a=rsa-sha256; d=gmail.com; s=20260707; b=abc',
        },
        { name: 'X-Spam-Status', value: 'No' },
        { name: 'X-Spam-Score', value: '-0.1' },
        {
          name: 'X-Spam-Tests',
          value: 'DKIM_SIGNED,DKIM_VALID,DKIM_VALID_AU,SPF_PASS',
        },
        {
          name: 'Received',
          value:
            'from mail-qv1-f47.google.com ([209.85.219.47]) by inbound.postmarkapp.com with ESMTPS; Tue, 22 Dec 2026 06:26:07 +0000',
        },
      ],
      'owner@gmail.com',
      'domainpulse.aclclouds.online',
    );

    expect(result.spfAuth).toBe('pass');
    expect(result.spfDomain).toBe('gmail.com');
    expect(result.dkimAuth).toBe('pass');
    expect(result.dmarcAuth).toBe('pass');
    expect(result.spamScore).toBe(-0.1);
    expect(result.score).toBe(100);
    expect(result.checks.find((c) => c.code === 'DOMAIN_MATCH')?.status).toBe(
      'WARN',
    );
    expect(result.checks.find((c) => c.code === 'SPAM')?.status).toBe('PASS');
  });

  it('flags missing auth and Reply-To mismatch', () => {
    const result = analyzeEmailHeaders([
      { name: 'From', value: 'orders@shop.example' },
      { name: 'Reply-To', value: 'scammer@other.example' },
    ]);

    expect(result.score).toBe(0);
    expect(result.dmarcAlignment.dmarcAligned).toBe(false);
    expect(result.checks.find((c) => c.code === 'REPLY_TO')?.status).toBe(
      'WARN',
    );
    expect(result.checks.find((c) => c.code === 'SPF')?.status).toBe('WARN');
  });
});

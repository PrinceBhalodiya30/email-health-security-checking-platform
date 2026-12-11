#!/usr/bin/env node
/**
 * Generates realistic DMARC aggregate-report emails (RFC 7489 Appendix C style):
 * a multipart/mixed message with a gzip or zip attachment, named like real
 * reporters name them (<receiver>!<domain>!<begin>!<end>.xml.gz).
 *
 *   node scripts/generate-dmarc-eml.js --domain shop.example --to dmarc-ab12@dmarc-in.example --out ./out [--days 7] [--format gzip|zip|xml]
 *
 * Output is local test data only. Nothing is sent.
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function xmlReport({ domain, orgName, reportId, begin, end, policy = 'none' }) {
  const rec = (ip, n, dkim, spf, dkimDom, spfDom) =>
    `<record><row><source_ip>${ip}</source_ip><count>${n}</count><policy_evaluated><disposition>none</disposition><dkim>${dkim}</dkim><spf>${spf}</spf></policy_evaluated></row><identifiers><header_from>${domain}</header_from></identifiers><auth_results><dkim><domain>${dkimDom}</domain><result>${dkim}</result></dkim><spf><domain>${spfDom}</domain><result>${spf}</result></spf></auth_results></record>`;
  return `<?xml version="1.0" encoding="UTF-8"?><feedback><report_metadata><org_name>${orgName}</org_name><email>noreply-dmarc-support@${orgName.toLowerCase().replace(/\W/g, '')}.test</email><report_id>${reportId}</report_id><date_range><begin>${begin}</begin><end>${end}</end></date_range></report_metadata><policy_published><domain>${domain}</domain><adkim>r</adkim><aspf>r</aspf><p>${policy}</p><sp>${policy}</sp><pct>100</pct></policy_published>${rec('198.51.100.10', 42, 'pass', 'pass', 'klaviyo.com', 'bounce.klaviyo.com')}${rec('209.85.220.41', 17, 'pass', 'pass', domain, domain)}${rec('203.0.113.9', 5, 'fail', 'fail', 'unknown-sender.test', 'unknown-sender.test')}</feedback>`;
}

function storeZip(name, content) {
  const n = Buffer.from(name);
  const crc = zlib.crc32(content) >>> 0;
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(content.length, 18); lh.writeUInt32LE(content.length, 22); lh.writeUInt16LE(n.length, 26);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16);
  ch.writeUInt32LE(content.length, 20); ch.writeUInt32LE(content.length, 24); ch.writeUInt16LE(n.length, 28);
  const cdOffset = 30 + n.length + content.length;
  const eo = Buffer.alloc(22);
  eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(1, 8); eo.writeUInt16LE(1, 10);
  eo.writeUInt32LE(46 + n.length, 12); eo.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([lh, n, content, ch, n, eo]);
}

function buildDmarcEml({ domain, to, orgName = 'google.com', day = 0, format = 'gzip', policy = 'none', reportId } = {}) {
  const begin = Math.floor(Date.UTC(2026, 10, 1 + day) / 1000);
  const end = begin + 86399;
  const id = reportId || `${begin}${Math.floor(Math.random() * 1e9)}`;
  const xml = Buffer.from(xmlReport({ domain, orgName, reportId: id, begin, end, policy }));
  const base = `${orgName}!${domain}!${begin}!${end}`;
  const att =
    format === 'zip'
      ? { name: `${base}.zip`, type: 'application/zip', data: storeZip(`${base}.xml`, xml) }
      : format === 'xml'
        ? { name: `${base}.xml`, type: 'text/xml', data: xml }
        : { name: `${base}.xml.gz`, type: 'application/gzip', data: zlib.gzipSync(xml) };
  const b64 = att.data.toString('base64').replace(/(.{76})/g, '$1\r\n');
  return Buffer.from(
    [
      `From: noreply-dmarc-support@${orgName}`,
      `To: ${to}`,
      `Subject: Report Domain: ${domain} Submitter: ${orgName} Report-ID: <${id}>`,
      `Date: ${new Date(end * 1000).toUTCString()}`,
      `Message-ID: <${id}@${orgName}>`,
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="dpboundary"',
      '',
      '--dpboundary',
      'Content-Type: text/plain; charset=UTF-8',
      '',
      `This is an aggregate report for ${domain}.`,
      '--dpboundary',
      `Content-Type: ${att.type}; name="${att.name}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${att.name}"`,
      '',
      b64,
      '--dpboundary--',
      '',
    ].join('\r\n'),
  );
}

module.exports = { buildDmarcEml, xmlReport };

if (require.main === module) {
  const a = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, arr) => (v.startsWith('--') ? [...acc, [v.slice(2), arr[i + 1]]] : acc), []));
  if (!a.domain || !a.to || !a.out) {
    console.error('usage: --domain <d> --to <rua address> --out <dir> [--days N] [--format gzip|zip|xml]');
    process.exit(2);
  }
  fs.mkdirSync(a.out, { recursive: true });
  for (let d = 0; d < Number(a.days || 1); d++) {
    const eml = buildDmarcEml({ domain: a.domain, to: a.to, day: d, format: a.format || 'gzip' });
    const file = path.join(a.out, `dmarc-${a.domain}-day${d}.eml`);
    fs.writeFileSync(file, eml);
    console.log(file);
  }
}

// Workflow C: real API :3100 + real worker (Redis DB 7) + Postgres. Local fixtures only; nothing external is contacted.
const zlib = require('node:zlib');
const { login, api, cookieHeader, sleep } = require('./lib');
const BASE = 'http://127.0.0.1:3100';
const stamp = Date.now();
const DOMAIN = `dmarc-qa-${stamp}.example.com`;
const out = (k, v) => console.log(k.padEnd(40), typeof v === 'string' ? v : JSON.stringify(v));

function zip(entries) {
  const L = [], C = []; let off = 0;
  for (const e of entries) {
    const n = Buffer.from(e.name), d = e.content, crc = zlib.crc32(d) >>> 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(d.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(d.length, 20); ch.writeUInt32LE(d.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    L.push(lh, n, d); C.push(ch, n); off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(C), eo = Buffer.alloc(22); eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(e => 0, 4); eo.writeUInt16LE(entries.length, 8); eo.writeUInt16LE(entries.length, 10); eo.writeUInt32LE(cd.length, 12); eo.writeUInt32LE(off, 16);
  return Buffer.concat([...L, cd, eo]);
}
const rec = (ip, count, dkim, spf, dkimDom, envFrom, domain = DOMAIN) => `<record><row><source_ip>${ip}</source_ip><count>${count}</count><policy_evaluated><disposition>none</disposition><dkim>${dkim}</dkim><spf>${spf}</spf></policy_evaluated></row><identifiers><header_from>${domain}</header_from><envelope_from>${envFrom}</envelope_from></identifiers><auth_results><dkim><domain>${dkimDom}</domain><result>${dkim}</result></dkim><spf><domain>${envFrom}</domain><result>${spf}</result></spf></auth_results></record>`;
function report(dayIdx, { spoof = true, domain = DOMAIN, id } = {}) {
  const begin = Math.floor(Date.UTC(2026, 10, 1 + dayIdx) / 1000);
  return `<?xml version="1.0"?><feedback><report_metadata><org_name>Example Receiver</org_name><report_id>${id || `r-${stamp}-${dayIdx}`}</report_id><date_range><begin>${begin}</begin><end>${begin + 86399}</end></date_range></report_metadata><policy_published><domain>${domain}</domain><adkim>r</adkim><aspf>r</aspf><p>none</p><pct>100</pct></policy_published>` +
    rec('198.51.100.10', 40, 'pass', 'pass', 'klaviyo.com', 'bounce.klaviyo.com', domain) +
    rec('209.85.220.41', 25, 'pass', 'pass', domain, domain, domain) +
    (spoof ? rec('203.0.113.9', 6, 'fail', 'fail', 'unknown-sender.test', 'unknown-sender.test', domain) : '') + `</feedback>`;
}
async function upload(s, domainId, name, buf, type = 'application/octet-stream') {
  const fd = new FormData(); fd.append('file', new Blob([buf], { type }), name);
  const res = await fetch(`${BASE}/api/domains/${domainId}/dmarc/reports/upload`, { method: 'POST', headers: { cookie: cookieHeader(s.cookies), 'x-csrf-token': s.csrfToken }, body: fd });
  const t = await res.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: res.status, json: j, text: t };
}
const eml = (xml) => Buffer.from(['From: dmarc@receiver.test', 'To: rua@x.test', 'Subject: Report', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=BB', '', '--BB', 'Content-Type: text/plain', '', 'report attached', '--BB', 'Content-Type: application/gzip; name="r.xml.gz"', 'Content-Transfer-Encoding: base64', 'Content-Disposition: attachment; filename="r.xml.gz"', '', zlib.gzipSync(Buffer.from(xml)).toString('base64').replace(/(.{76})/g, '$1\r\n'), '--BB--', ''].join('\r\n'));

(async () => {
  const s = await login(`qa-dmarc-${stamp}@example.com`, BASE);
  const o = await login(`qa-dmarc-outsider-${stamp}@example.com`, BASE);
  const d = await api(s, 'POST', '/api/domains', { domain: DOMAIN });
  const id = d.json.id; out('domain', d.status);
  const imports = async () => (await api(s, 'GET', `/api/domains/${id}/dmarc/imports`)).json;
  const ready = async () => (await api(s, 'GET', `/api/domains/${id}/dmarc/readiness`)).json;

  const r = [];
  r.push(['xml', await upload(s, id, 'd0.xml', Buffer.from(report(0)), 'text/xml')]);
  r.push(['gzip', await upload(s, id, 'd1.xml.gz', zlib.gzipSync(Buffer.from(report(1))))]);
  r.push(['zip', await upload(s, id, 'd2.zip', zip([{ name: 'd2.xml', content: Buffer.from(report(2)) }]))]);
  r.push(['eml', await upload(s, id, 'd3.eml', eml(report(3)), 'message/rfc822')]);
  for (const [k, v] of r) out(`upload ${k}`, `${v.status} ${v.text.slice(0, 110)}`);
  await sleep(6000);
  out('imports after 4 uploads', ((await imports()).items || []).map((i) => i.status));
  const rd1 = await ready(); out('readiness (4 days)', { ready: rd1.ready ?? rd1.status, days: rd1.coverageDays ?? rd1.distinctDays, reasons: (rd1.blockers || rd1.reasons || rd1.messages || []).slice(0, 3) });

  // adversarial
  const adv = {
    duplicate: await upload(s, id, 'd0b.xml', Buffer.from(report(0, { id: `r-${stamp}-0` }))),
    dtd: await upload(s, id, 'dtd.xml', Buffer.from(`<?xml version="1.0"?><!DOCTYPE feedback [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>` + report(9).replace('<?xml version="1.0"?>', '').replace('Example Receiver', '&xxe;'))),
    traversal: await upload(s, id, 'trav.zip', zip([{ name: '../../evil.xml', content: Buffer.from(report(9)) }])),
    wrongDomain: await upload(s, id, 'wrong.xml', Buffer.from(report(10, { domain: 'other-domain.example' }))),
    junk: await upload(s, id, 'junk.gz', Buffer.from('not a gzip at all')),
    bomb: await upload(s, id, 'bomb.gz', zlib.gzipSync(Buffer.alloc(40 * 1024 * 1024, 0x41))),
    empty: await upload(s, id, 'empty.xml', Buffer.alloc(0)),
    outsider: await upload(o, id, 'o.xml', Buffer.from(report(11))),
  };
  for (const [k, v] of Object.entries(adv)) out(`adversarial ${k}`, `${v.status} ${v.text.slice(0, 120)}`);
  await sleep(5000);
  const { PrismaClient } = require('../backend/node_modules/@prisma/client'); const prisma = new PrismaClient();
  out('import outcomes (DB)', (await prisma.dmarc_report_imports.findMany({ where: { domain_id: id }, orderBy: { received_at: 'asc' }, select: { original_name: true, status: true, error_code: true } })).map((i) => `${i.original_name}=${i.status}${i.error_code ? ':' + i.error_code : ''}`));
  await prisma.$disconnect();

  for (let day = 4; day < 8; day++) await upload(s, id, `d${day}.xml`, Buffer.from(report(day)));
  await sleep(8000);
  const sendersRes = await api(s, 'GET', `/api/domains/${id}/dmarc/senders`);
  const senders = sendersRes.json.items || sendersRes.json;
  out('senders', senders.map((x) => ({ id: x.id.slice(0, 6), ip: x.sourceIp || x.source_ip, provider: x.providerName || x.provider || x.providerHint, status: x.status, aligned: x.authentication || x.alignment || x.passRate })));
  const rd2 = await ready(); out('readiness (8 days, unknown spoofer)', rd2);

  const spoof = senders.find((x) => x.providerName === 'Unknown sender' || x.provider === 'Unknown sender');
  const legit = senders.filter((x) => x !== spoof);
  const ow = await api(o, 'PATCH', `/api/domains/${id}/dmarc/senders/${spoof.id}/status`, { status: 'APPROVED' });
  out('outsider approve attempt', `${ow.status}`);
  out('block spoofer', (await api(s, 'PATCH', `/api/domains/${id}/dmarc/senders/${spoof.id}/status`, { status: 'BLOCKED', reason: 'Not mine' })).status);
  for (const l of legit) await api(s, 'PATCH', `/api/domains/${id}/dmarc/senders/${l.id}/status`, { status: 'APPROVED' });
  const rd3 = await ready(); out('readiness (approved + blocked)', rd3);
  const setup = await api(s, 'GET', `/api/domains/${id}/dmarc/setup`); out('setup helper', setup.text.slice(0, 400));
  const outsiderRead = await api(o, 'GET', `/api/domains/${id}/dmarc/readiness`); out('outsider read readiness', outsiderRead.status);
  console.log('DOMAIN_ID', id);
})().catch((e) => { console.error(e); process.exit(1); });

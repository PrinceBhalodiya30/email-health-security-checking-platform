// Live DNSBL check through the real provider class + real Node DNS adapter (public DNS queries only, no cache writes).
require('../backend/node_modules/dotenv').config({ path: require('node:path').join(__dirname, '../backend/.env') });
const { ConfigurableBlocklistProvider } = require('../backend/dist/modules/scanner/infrastructure/providers/configurable-blocklist.provider');
const dnsMod = require('../backend/dist/infrastructure/dns/node-dns.adapter');
const Adapter = dnsMod.NodeDnsAdapter || Object.values(dnsMod).find((v) => typeof v === 'function');
const cfg = { get: (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d) };
const prisma = { blocklist_cache: { findUnique: async () => null, upsert: async () => ({}), findFirst: async () => null, create: async () => ({}), update: async () => ({}), deleteMany: async () => ({}) } };
(async () => {
  let dns; try { dns = new Adapter(cfg); } catch { dns = new Adapter(); }
  const prov = new ConfigurableBlocklistProvider(cfg, dns, prisma);
  for (const [label, domain, ips] of [['DNSBL test point 127.0.0.2 + DBL test domain', 'dbltest.com', ['127.0.0.2']], ['clean public IP + clean domain', 'example.com', ['9.9.9.9']]]) {
    const r = await prov.checkDomain(domain, ips);
    const by = {}; for (const x of r.results) by[`${x.provider}|${x.status}`] = (by[`${x.provider}|${x.status}`] || 0) + 1;
    console.log(label, '->', JSON.stringify(by));
    console.log('  detail', JSON.stringify(r.results.filter((x) => x.status !== 'NOT_LISTED').slice(0, 4).map((x) => [x.provider, x.target, x.status, x.detail && String(x.detail).slice(0, 60)])));
  }
})().catch((e) => { console.error(e.message.slice(0, 300)); process.exit(1); });

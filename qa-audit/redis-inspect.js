const Redis = require('../backend/node_modules/ioredis');
const { sleep } = require('./lib');

(async () => {
  const redis = new Redis({ host: '127.0.0.1', port: 6379 });
  const filter = process.argv[2] || '';
  const keys = await redis.keys('bull:*');
  const out = [];
  for (const key of keys) {
    const type = await redis.type(key);
    if (type !== 'hash') continue;
    const data = await redis.hgetall(key);
    if (filter && !key.includes(filter)) continue;
    out.push({ key, name: data.name, id: data.id, data: data.data, processedOn: data.processedOn, finishedOn: data.finishedOn, state: data.state });
  }
  console.log(JSON.stringify(out, null, 2));
  await redis.quit();
})().catch((e) => { console.error(e); process.exit(1); });

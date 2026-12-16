/* Database-level verification for Sendora billing & entitlements migrations
 * (20261216000002 / 20261216000003). Run: node prisma/tests/billing-integrity.verify.cjs
 * Every test runs inside a transaction that is rolled back, except the concurrency test, which
 * commits uniquely-named throwaway rows and deletes them afterwards. Uses DATABASE_URL from the environment/.env
 * and never prints it. Refuses to run unless the database host is localhost/127.0.0.1. */
require('dotenv/config');
const { randomUUID } = require('crypto');
const { PrismaClient } = require('@prisma/client');
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '')) {
  console.error('Refusing to run: DATABASE_URL is not a local database'); process.exit(2);
}
const prisma = new PrismaClient();
const ROLLBACK = Symbol('rollback');
let pass = 0, fail = 0; const results = [];

async function T(name, fn) {
  try {
    await prisma.$transaction(async (tx) => {
      const c = {
        q: (s, ...a) => tx.$queryRawUnsafe(s, ...a),
        x: (s, ...a) => tx.$executeRawUnsafe(s, ...a),
        async fails(pattern, s, ...a) {
          await tx.$executeRawUnsafe('SAVEPOINT sp');
          try { await tx.$executeRawUnsafe(s, ...a); }
          catch (e) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT sp');
            if (!pattern.test(e.message)) throw new Error(`failed with unexpected error: ${e.message.slice(0, 200)}`);
            return;
          }
          throw new Error(`expected failure ${pattern} but statement succeeded: ${s.slice(0, 80)}`);
        },
        async user() { const id = randomUUID(); await tx.$executeRawUnsafe(`INSERT INTO users(id,email) VALUES ($1,$2)`, id, `t-${id}@example.test`); return id; },
        async ws(owner) { const id = randomUUID(); await tx.$executeRawUnsafe(`INSERT INTO workspaces(id,name,created_by_user_id) VALUES ($1,'t',$2)`, id, owner);
          await tx.$executeRawUnsafe(`INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES ($1,$2,'OWNER')`, id, owner); return id; },
        async dom(ws, user, verified = true, name) { const id = randomUUID();
          await tx.$executeRawUnsafe(`INSERT INTO domains(id,user_id,workspace_id,name,verified_at) VALUES ($1,$2,$3,$4,${verified ? 'now()' : 'NULL'})`, id, user, ws, name || `d${id.slice(0, 8)}.example.test`); return id; },
        async sub(ws, user, qty, status = 'ACTIVE') { const id = randomUUID();
          await tx.$executeRawUnsafe(`INSERT INTO subscriptions(id,workspace_id,user_id,product_id,plan_id,status,domain_count,provider,provider_subscription_id)
            SELECT $1,$2,$3,p.id,p.plan_id,$4::sub_status,$5,'TESTPAY',$6 FROM products p WHERE p.code='PROTECT_PER_DOMAIN'`, id, ws, user, status, qty, 'ps_' + id); return id; },
      };
      await fn(c);
      throw ROLLBACK;
    }, { timeout: 60000 });
  } catch (e) {
    if (e === ROLLBACK) { pass++; results.push(['PASS', name]); return; }
    fail++; results.push(['FAIL', name + ' :: ' + e.message.slice(0, 300)]);
  }
}
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'assert'}: expected ${b}, got ${a}`); };
const n = (r) => Number(r[0].c);

(async () => {
  // ---- catalogue / constraint presence ----
  await T('constraints & unique indexes exist', async (c) => {
    const want = ['subscriptions_workspace_id_fkey', 'orders_workspace_id_fkey', 'service_jobs_workspace_id_fkey',
      'monitoring_domains_workspace_id_fkey', 'workspace_billing_accounts_workspace_id_fkey', 'orders_domain_needs_workspace_chk',
      'payments_event_ref_chk', 'subscriptions_billing_ref'];
    const r = await c.q(`SELECT conname FROM pg_constraint WHERE conname = ANY($1)`, want);
    eq(r.length, want.length, 'constraints present');
    const idx = await c.q(`SELECT indexname FROM pg_indexes WHERE indexname IN ('subscriptions_one_live_per_plan_key','payments_provider_event_key','orders_provider_checkout_key','billing_webhook_events_provider_event_key','workspace_billing_accounts_provider_customer_key','monitoring_domains_one_active_key')`);
    eq(idx.length, 6, 'indexes present');
    const def = await c.q(`SELECT indexdef FROM pg_indexes WHERE indexname='subscriptions_one_live_per_plan_key'`);
    if (!/workspace_id, plan_id/.test(def[0].indexdef)) throw new Error('live-sub index is not per workspace');
    const fk = await c.q(`SELECT confdeltype d FROM pg_constraint WHERE conname='monitoring_domains_subscription_id_fkey'`);
    eq(fk[0].d, 'r', 'monitoring->subscription is RESTRICT');
  });
  await T('approved plan definitions seeded; products inactive, no prices', async (c) => {
    const p = await c.q(`SELECT code,max_domains FROM plans ORDER BY code`);
    eq(p.find(x => x.code === 'FREE').max_domains, 25); eq(p.find(x => x.code === 'PROTECT').max_domains, 25);
    const pr = await c.q(`SELECT count(*) c FROM products WHERE active OR price_minor IS NOT NULL OR stripe_price_id IS NOT NULL OR provider_price_id IS NOT NULL`);
    eq(n(pr), 0, 'no active/priced products');
  });

  // ---- capacity ----
  await T('25-domain cap per workspace; 26th rejected; soft-delete frees a slot; other workspace unaffected', async (c) => {
    const u = await c.user(), w1 = await c.ws(u), w2 = await c.ws(u);
    const ids = []; for (let i = 0; i < 25; i++) ids.push(await c.dom(w1, u));
    await c.fails(/at most 25 saved domains/, `INSERT INTO domains(user_id,workspace_id,name) VALUES ($1,$2,'overflow.example.test')`, u, w1);
    await c.x(`UPDATE domains SET deleted_at=now() WHERE id=$1`, ids[0]);
    await c.dom(w1, u);
    await c.fails(/at most 25/, `INSERT INTO domains(user_id,workspace_id,name) VALUES ($1,$2,'overflow2.example.test')`, u, w1);
    await c.dom(w2, u); // isolation
  });
  await T('restoring a soft-deleted domain into a full workspace is rejected', async (c) => {
    const u = await c.user(), w = await c.ws(u); const first = await c.dom(w, u);
    await c.x(`UPDATE domains SET deleted_at=now() WHERE id=$1`, first);
    for (let i = 0; i < 25; i++) await c.dom(w, u);
    await c.fails(/at most 25/, `UPDATE domains SET deleted_at=NULL WHERE id=$1`, first);
  });
  await T('moving a domain into a full workspace is rejected', async (c) => {
    const u = await c.user(), wf = await c.ws(u), wo = await c.ws(u);
    for (let i = 0; i < 25; i++) await c.dom(wf, u);
    const d = await c.dom(wo, u);
    await c.fails(/at most 25/, `UPDATE domains SET workspace_id=$1 WHERE id=$2`, wf, d);
  });
  await T('domain with monitoring/orders cannot change workspace', async (c) => {
    const u = await c.user(), w1 = await c.ws(u), w2 = await c.ws(u); const d = await c.dom(w1, u);
    await c.x(`INSERT INTO monitoring_domains(domain_id,name,user_id,active) SELECT id,name,$2,false FROM domains WHERE id=$1`, d, u);
    await c.fails(/cannot change workspace/, `UPDATE domains SET workspace_id=$1 WHERE id=$2`, w2, d);
  });

  // ---- subscriptions ----
  await T('subscription: OWNER purchaser required; quantity <= eligible verified domains; cap 25; per-workspace uniqueness', async (c) => {
    const owner = await c.user(), other = await c.user(), w = await c.ws(owner);
    await c.x(`INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES ($1,$2,'ADMIN')`, w, other);
    for (let i = 0; i < 3; i++) await c.dom(w, owner, true);
    await c.dom(w, owner, false); // unverified: not eligible
    await c.fails(/Only a workspace OWNER/, `INSERT INTO subscriptions(workspace_id,user_id,product_id,plan_id,status,domain_count,provider,provider_subscription_id)
      SELECT $1,$2,p.id,p.plan_id,'ACTIVE',1,'TESTPAY','ps_a' FROM products p WHERE p.code='PROTECT_PER_DOMAIN'`, w, other);
    await c.fails(/exceeds the 3 eligible/, `INSERT INTO subscriptions(workspace_id,user_id,product_id,plan_id,status,domain_count,provider,provider_subscription_id)
      SELECT $1,$2,p.id,p.plan_id,'ACTIVE',4,'TESTPAY','ps_b' FROM products p WHERE p.code='PROTECT_PER_DOMAIN'`, w, owner);
    const s = await c.sub(w, owner, 3);
    await c.fails(/already exists|unique|duplicate/i, `INSERT INTO subscriptions(workspace_id,user_id,product_id,plan_id,status,domain_count,provider,provider_subscription_id)
      SELECT $1,$2,p.id,p.plan_id,'ACTIVE',1,'TESTPAY','ps_dup' FROM products p WHERE p.code='PROTECT_PER_DOMAIN'`, w, owner);
    await c.fails(/different workspace|cannot move/, `UPDATE subscriptions SET workspace_id=$1 WHERE id=$2`, (await c.ws(owner)), s);
    await c.fails(/exceeds the limit of 25/, `UPDATE subscriptions SET domain_count=26 WHERE id=$1`, s);
    // another workspace may hold its own live subscription for the same plan
    const w2 = await c.ws(owner); await c.dom(w2, owner, true); await c.sub(w2, owner, 1);
  });
  await T('subscription needs a provider reference once live (provider-neutral); INCOMPLETE does not', async (c) => {
    const o = await c.user(), w = await c.ws(o); await c.dom(w, o);
    await c.fails(/subscriptions_billing_ref/, `INSERT INTO subscriptions(workspace_id,user_id,product_id,plan_id,status,domain_count)
      SELECT $1,$2,p.id,p.plan_id,'ACTIVE',1 FROM products p WHERE p.code='PROTECT_PER_DOMAIN'`, w, o);
    await c.x(`INSERT INTO subscriptions(workspace_id,user_id,product_id,plan_id,status,domain_count)
      SELECT $1,$2,p.id,p.plan_id,'INCOMPLETE',1 FROM products p WHERE p.code='PROTECT_PER_DOMAIN'`, w, o);
    await c.fails(/ref_needs_provider/, `INSERT INTO subscriptions(workspace_id,user_id,product_id,plan_id,status,domain_count,provider_subscription_id)
      SELECT $1,$2,p.id,p.plan_id,'INCOMPLETE',1,'x' FROM products p WHERE p.code='PROTECT_PER_DOMAIN'`, w, o);
  });

  // ---- monitoring / protected domains ----
  await T('protected domains: workspace derived; qty limit; no double count; cross-workspace blocked; non-live sub blocked', async (c) => {
    const o = await c.user(), w1 = await c.ws(o), w2 = await c.ws(o);
    const a = await c.dom(w1, o), b = await c.dom(w1, o), x = await c.dom(w2, o);
    await c.dom(w2, o);
    const s = await c.sub(w1, o, 1);
    await c.x(`INSERT INTO monitoring_domains(domain_id,name,user_id,subscription_id) SELECT id,name,$2,$3 FROM domains WHERE id=$1`, a, o, s);
    const mw = await c.q(`SELECT workspace_id FROM monitoring_domains WHERE domain_id=$1`, a); eq(mw[0].workspace_id, w1, 'workspace auto-filled');
    await c.fails(/limit reached/, `INSERT INTO monitoring_domains(domain_id,name,user_id,subscription_id) SELECT id,name,$2,$3 FROM domains WHERE id=$1`, b, o, s);
    await c.fails(/different workspace/, `INSERT INTO monitoring_domains(domain_id,name,user_id,subscription_id) SELECT id,name,$2,$3 FROM domains WHERE id=$1`, x, o, s);
    await c.fails(/limit reached|already exists/i, `INSERT INTO monitoring_domains(domain_id,name,user_id,subscription_id) SELECT id,name,$2,$3 FROM domains WHERE id=$1`, a, o, s);
    await c.fails(/must equal the domain/, `INSERT INTO monitoring_domains(domain_id,name,user_id,workspace_id,active) SELECT id,name,$2,$3,false FROM domains WHERE id=$1`, b, o, w2);
    const inc = await c.sub(w2, o, 1, 'INCOMPLETE');
    await c.fails(/cannot monitor new domains/, `INSERT INTO monitoring_domains(domain_id,name,user_id,subscription_id) SELECT id,name,$2,$3 FROM domains WHERE id=$1`, x, o, inc);
  });
  await T('PROTECT plan must include monitoring; FREE-plan subscription cannot monitor', async (c) => {
    const o = await c.user(), w = await c.ws(o), d = await c.dom(w, o);
    const s = await c.sub(w, o, 1);
    await c.x(`UPDATE plans SET monitoring_enabled=false WHERE code='PROTECT'`);
    await c.fails(/does not include monitoring/, `INSERT INTO monitoring_domains(domain_id,name,user_id,subscription_id) SELECT id,name,$2,$3 FROM domains WHERE id=$1`, d, o, s);
  });
  await T('Free has no recurring monitoring: active monitor needs a subscription; unverified domain rejected; inactive row allowed', async (c) => {
    const o = await c.user(), w = await c.ws(o), d = await c.dom(w, o), u = await c.dom(w, o, false);
    await c.fails(/requires a Protect subscription/, `INSERT INTO monitoring_domains(domain_id,name,user_id) SELECT id,name,$2 FROM domains WHERE id=$1`, d, o);
    await c.fails(/must be verified/, `INSERT INTO monitoring_domains(domain_id,name,user_id) SELECT id,name,$2 FROM domains WHERE id=$1`, u, o);
    await c.x(`INSERT INTO monitoring_domains(domain_id,name,user_id,active) SELECT id,name,$2,false FROM domains WHERE id=$1`, d, o);
  });
  await T('domains.workspace_id is NOT NULL with RESTRICT', async (c) => {
    const o = await c.user();
    await c.fails(/23502|null value|not-null|Failing row/i, `INSERT INTO domains(user_id,name) VALUES ($1,'nows.example.test')`, o);
    const fk = await c.q(`SELECT confdeltype d FROM pg_constraint WHERE conname='domains_workspace_id_fkey'`);
    eq(fk[0].d, 'r', 'domains->workspace is RESTRICT');
  });
  await T('PAST_DUE subscription may keep an already-allowed monitor slot (grace is enforced by the app)', async (c) => {
    const o = await c.user(), w = await c.ws(o), d = await c.dom(w, o);
    const s = await c.sub(w, o, 1, 'PAST_DUE');
    await c.x(`INSERT INTO monitoring_domains(domain_id,name,user_id,subscription_id) SELECT id,name,$2,$3 FROM domains WHERE id=$1`, d, o, s);
  });
  await T('cancellation: monitors deactivate, rows/history/domains/scans preserved; hard delete blocked', async (c) => {
    const o = await c.user(), w = await c.ws(o), d = await c.dom(w, o);
    const s = await c.sub(w, o, 1);
    const scan = randomUUID();
    await c.x(`INSERT INTO scans(id,domain_id,normalized_domain,user_id) SELECT $1,id,name,$3 FROM domains WHERE id=$2`, scan, d, o);
    await c.x(`INSERT INTO monitoring_domains(domain_id,name,user_id,subscription_id) SELECT id,name,$2,$3 FROM domains WHERE id=$1`, d, o, s);
    await c.x(`UPDATE subscriptions SET status='CANCELED', canceled_at=now() WHERE id=$1`, s);
    const m = await c.q(`SELECT active FROM monitoring_domains WHERE domain_id=$1`, d); eq(m.length, 1, 'monitor row kept'); eq(m[0].active, false, 'monitor deactivated');
    eq(n(await c.q(`SELECT count(*) c FROM scans WHERE id=$1`, scan)), 1, 'scan kept');
    eq(n(await c.q(`SELECT count(*) c FROM domains WHERE id=$1`, d)), 1, 'domain kept');
    await c.fails(/not allowed \(financial retention\)/, `DELETE FROM subscriptions WHERE id=$1`, s);
    await c.fails(/foreign key|violates|cannot change workspace/i, `DELETE FROM workspaces WHERE id=$1`, w);
  });
  await T('soft-deleting a domain deactivates its monitor but keeps the row', async (c) => {
    const o = await c.user(), w = await c.ws(o), d = await c.dom(w, o);
    const sub = await c.sub(w, o, 1);
    await c.x(`INSERT INTO monitoring_domains(domain_id,name,user_id,subscription_id) SELECT id,name,$2,$3 FROM domains WHERE id=$1`, d, o, sub);
    await c.x(`UPDATE domains SET deleted_at=now() WHERE id=$1`, d);
    const m = await c.q(`SELECT active FROM monitoring_domains WHERE domain_id=$1`, d); eq(m[0].active, false);
  });

  // ---- Done for You orders / service jobs ----
  await T('Done for You: order + service job with NO subscription; scan refs kept; workspace inherited', async (c) => {
    const o = await c.user(), w = await c.ws(o), d = await c.dom(w, o);
    const s1 = randomUUID(), s2 = randomUUID(), ord = randomUUID(), job = randomUUID();
    for (const s of [s1, s2]) await c.x(`INSERT INTO scans(id,domain_id,normalized_domain,user_id) SELECT $1,id,name,$3 FROM domains WHERE id=$2`, s, d, o);
    await c.x(`INSERT INTO orders(id,user_id,customer_email,product_id,workspace_id,domain_id,amount_minor,provider,provider_checkout_id)
      SELECT $1,$2,'t@example.test',p.id,$3,$4,0,'TESTPAY','co_1' FROM products p WHERE p.code='DONE_FOR_YOU'`, ord, o, w, d);
    await c.x(`INSERT INTO service_jobs(id,order_id,domain_id,before_scan_id,after_scan_id) VALUES ($1,$2,$3,$4,$5)`, job, ord, d, s1, s2);
    const j = await c.q(`SELECT workspace_id FROM service_jobs WHERE id=$1`, job); eq(j[0].workspace_id, w, 'job inherits order workspace');
    eq(n(await c.q(`SELECT count(*) c FROM subscriptions WHERE workspace_id=$1`, w)), 0, 'no subscription needed');
    await c.fails(/already exists|unique|duplicate/i, `INSERT INTO orders(user_id,customer_email,product_id,workspace_id,amount_minor,provider,provider_checkout_id)
      SELECT $1,'t@example.test',p.id,$2,0,'TESTPAY','co_1' FROM products p WHERE p.code='DONE_FOR_YOU'`, o, w);
  });
  await T('orders/service_jobs reject cross-workspace domains, orphan domain, foreign scans', async (c) => {
    const o = await c.user(), w1 = await c.ws(o), w2 = await c.ws(o), d1 = await c.dom(w1, o), d2 = await c.dom(w2, o);
    await c.fails(/different workspace/, `INSERT INTO orders(user_id,customer_email,product_id,workspace_id,domain_id,amount_minor)
      SELECT $1,'t@example.test',p.id,$2,$3,0 FROM products p WHERE p.code='DONE_FOR_YOU'`, o, w1, d2);
    await c.fails(/orders_domain_needs_workspace_chk|different workspace/, `INSERT INTO orders(user_id,customer_email,product_id,domain_id,amount_minor)
      SELECT $1,'t@example.test',p.id,$2,0 FROM products p WHERE p.code='DONE_FOR_YOU'`, o, d1);
    const ord = randomUUID(); await c.x(`INSERT INTO orders(id,user_id,customer_email,product_id,workspace_id,domain_id,amount_minor)
      SELECT $1,$2,'t@example.test',p.id,$3,$4,0 FROM products p WHERE p.code='DONE_FOR_YOU'`, ord, o, w1, d1);
    const foreign = randomUUID(); await c.x(`INSERT INTO scans(id,domain_id,normalized_domain,user_id) SELECT $1,id,name,$3 FROM domains WHERE id=$2`, foreign, d2, o);
    await c.fails(/must be a scan of the job/, `INSERT INTO service_jobs(order_id,domain_id,before_scan_id) VALUES ($1,$2,$3)`, ord, d1, foreign);
    await c.fails(/must equal its order/, `INSERT INTO service_jobs(order_id,domain_id,workspace_id) VALUES ($1,$2,$3)`, ord, d1, w2);
  });

  // ---- payments / webhooks / customers ----
  await T('payments & webhooks idempotent for any provider; parent exclusivity; billing accounts unique', async (c) => {
    const o = await c.user(), w = await c.ws(o), d = await c.dom(w, o), sub = await c.sub(w, o, 1);
    await c.x(`INSERT INTO payments(subscription_id,provider,provider_event_id,amount_minor,status) VALUES ($1,'TESTPAY','evt_1',100,'SUCCEEDED')`, sub);
    await c.fails(/already exists|unique|duplicate/i, `INSERT INTO payments(subscription_id,provider,provider_event_id,amount_minor,status) VALUES ($1,'TESTPAY','evt_1',100,'SUCCEEDED')`, sub);
    await c.x(`INSERT INTO payments(subscription_id,provider,provider_event_id,amount_minor,status) VALUES ($1,'OTHERPAY','evt_1',100,'SUCCEEDED')`, sub); // other provider may reuse ids
    await c.fails(/payments_event_ref_chk/, `INSERT INTO payments(subscription_id,amount_minor,status) VALUES ($1,1,'SUCCEEDED')`, sub);
    await c.fails(/payments_one_parent/, `INSERT INTO payments(provider,provider_event_id,amount_minor,status) VALUES ('TESTPAY','evt_9',1,'SUCCEEDED')`);
    await c.x(`INSERT INTO billing_webhook_events(provider,provider_event_id,type,payload) VALUES ('TESTPAY','evt_1','x','{}')`);
    await c.fails(/already exists|unique|duplicate/i, `INSERT INTO billing_webhook_events(provider,provider_event_id,type,payload) VALUES ('TESTPAY','evt_1','x','{}')`);
    await c.x(`INSERT INTO workspace_billing_accounts(workspace_id,provider,provider_customer_id) VALUES ($1,'TESTPAY','cus_1')`, w);
    await c.fails(/already exists|unique|duplicate/i, `INSERT INTO workspace_billing_accounts(workspace_id,provider,provider_customer_id) VALUES ($1,'TESTPAY','cus_2')`, w);
    await c.fails(/provider_chk|check/i, `INSERT INTO workspace_billing_accounts(workspace_id,provider,provider_customer_id) VALUES ($1,'bad provider','cus_3')`, (await c.ws(o)));
    await c.fails(/non_negative|check|amount_minor/i, `INSERT INTO payments(subscription_id,provider,provider_event_id,amount_minor,status) VALUES ($1,'TESTPAY','evt_neg',-1,'SUCCEEDED')`, sub);
  });

  // ---- concurrency (committed, then cleaned) ----
  {
    const tag = randomUUID(); const u = randomUUID(), w = randomUUID();
    try {
      await prisma.$executeRawUnsafe(`INSERT INTO users(id,email) VALUES ($1,$2)`, u, `conc-${tag}@example.test`);
      await prisma.$executeRawUnsafe(`INSERT INTO workspaces(id,name,created_by_user_id) VALUES ($1,'conc',$2)`, w, u);
      const attempts = Array.from({ length: 40 }, (_, i) =>
        prisma.$executeRawUnsafe(`INSERT INTO domains(user_id,workspace_id,name) VALUES ($1,$2,$3)`, u, w, `c${i}-${tag.slice(0, 8)}.example.test`).then(() => 'ok', (e) => (/at most 25/.test(e.message) ? 'limit' : 'ERR:' + e.message.slice(0, 120))));
      const out = await Promise.all(attempts);
      const ok = out.filter(x => x === 'ok').length, lim = out.filter(x => x === 'limit').length;
      const stored = n(await prisma.$queryRawUnsafe(`SELECT count(*) c FROM domains WHERE workspace_id=$1 AND deleted_at IS NULL`, w));
      if (ok === 25 && lim === 15 && stored === 25) { pass++; results.push(['PASS', 'concurrency: 40 simultaneous inserts -> exactly 25 stored, 15 rejected']); }
      else { fail++; results.push(['FAIL', `concurrency: ok=${ok} limit=${lim} stored=${stored} other=${out.filter(x => x.startsWith('ERR')).slice(0, 2)}`]); }
    } catch (e) { fail++; results.push(['FAIL', 'concurrency setup: ' + e.message.slice(0, 200)]); }
    finally {
      await prisma.$executeRawUnsafe(`DELETE FROM domains WHERE workspace_id=$1`, w).catch(() => {});
      await prisma.$executeRawUnsafe(`DELETE FROM workspaces WHERE id=$1`, w).catch(() => {});
      await prisma.$executeRawUnsafe(`DELETE FROM users WHERE id=$1`, u).catch(() => {});
    }
  }
  await T('concurrency: parallel monitor activations never exceed subscription quantity (committed rows cleaned in finally)', async () => {}); // placeholder replaced below
  results.pop(); pass--;
  {
    const tag = randomUUID().slice(0, 8); const u = randomUUID(), w = randomUUID(); const sid = randomUUID(); const doms = [];
    try {
      await prisma.$executeRawUnsafe(`INSERT INTO users(id,email) VALUES ($1,$2)`, u, `conc2-${tag}@example.test`);
      await prisma.$executeRawUnsafe(`INSERT INTO workspaces(id,name,created_by_user_id) VALUES ($1,'conc2',$2)`, w, u);
      await prisma.$executeRawUnsafe(`INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES ($1,$2,'OWNER')`, w, u);
      for (let i = 0; i < 6; i++) { const d = randomUUID(); doms.push(d);
        await prisma.$executeRawUnsafe(`INSERT INTO domains(id,user_id,workspace_id,name,verified_at) VALUES ($1,$2,$3,$4,now())`, d, u, w, `m${i}-${tag}.example.test`); }
      await prisma.$executeRawUnsafe(`INSERT INTO subscriptions(id,workspace_id,user_id,product_id,plan_id,status,domain_count,provider,provider_subscription_id)
        SELECT $1,$2,$3,p.id,p.plan_id,'ACTIVE',3,'TESTPAY',$4 FROM products p WHERE p.code='PROTECT_PER_DOMAIN'`, sid, w, u, 'ps_' + sid);
      const out = await Promise.all(doms.map(d => prisma.$executeRawUnsafe(`INSERT INTO monitoring_domains(domain_id,name,user_id,subscription_id) SELECT id,name,$2,$3 FROM domains WHERE id=$1`, d, u, sid).then(() => 'ok', (e) => (/limit reached/.test(e.message) ? 'limit' : 'ERR:' + e.message.slice(0, 120)))));
      const stored = n(await prisma.$queryRawUnsafe(`SELECT count(*) c FROM monitoring_domains WHERE subscription_id=$1 AND active`, sid));
      if (out.filter(x => x === 'ok').length === 3 && stored === 3) { pass++; results.push(['PASS', 'concurrency: 6 parallel monitor activations on quantity 3 -> exactly 3 active']); }
      else { fail++; results.push(['FAIL', `monitor concurrency: ${JSON.stringify(out)} stored=${stored}`]); }
    } catch (e) { fail++; results.push(['FAIL', 'monitor concurrency setup: ' + e.message.slice(0, 200)]); }
    finally {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL app.allow_financial_delete = 'on'`);
        await tx.$executeRawUnsafe(`DELETE FROM monitoring_domains WHERE workspace_id=$1`, w);
        await tx.$executeRawUnsafe(`DELETE FROM subscriptions WHERE id=$1`, sid);
        await tx.$executeRawUnsafe(`DELETE FROM domains WHERE workspace_id=$1`, w);
        await tx.$executeRawUnsafe(`DELETE FROM workspace_memberships WHERE workspace_id=$1`, w);
        await tx.$executeRawUnsafe(`DELETE FROM workspaces WHERE id=$1`, w);
        await tx.$executeRawUnsafe(`DELETE FROM users WHERE id=$1`, u);
      }).catch((e) => results.push(['WARN', 'cleanup failed: ' + e.message.slice(0, 150)]));
    }
  }

  for (const [s, m] of results) console.log(s.padEnd(5), m);
  console.log(`\n${pass} passed, ${fail} failed`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
})();

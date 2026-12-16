/**
 * Live check of POST /api/webhooks/stripe on an isolated API (scratch DB). It never calls Stripe:
 * only signature handling and routing are exercised, with event types the handler ignores.
 * Usage: LIVE_API=http://127.0.0.1:3100 WEBHOOK_SECRET=whsec_… EXPECT=configured|unconfigured node …
 */
const Stripe = require('stripe');
const API = process.env.LIVE_API || 'http://127.0.0.1:3100';
const SECRET = process.env.WEBHOOK_SECRET || 'whsec_localtest';
const EXPECT = process.env.EXPECT || 'configured';
const stripe = new Stripe('sk_test_local_signature_only');
const results = [];
const check = (n, ok, d = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  -> ' + d}`); };

const post = async (body, header) => {
  const r = await fetch(`${API}/api/webhooks/stripe`, { method: 'POST', headers: { 'content-type': 'application/json', ...(header ? { 'stripe-signature': header } : {}) }, body });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, json: j };
};

(async () => {
  const body = JSON.stringify({ id: 'evt_live_1', object: 'event', type: 'customer.created', data: { object: { id: 'cus_x' } } });
  const sign = (secret = SECRET, ts) => stripe.webhooks.generateTestHeaderString({ payload: body, secret, ...(ts ? { timestamp: ts } : {}) });
  if (EXPECT === 'unconfigured') {
    const r = await post(body, sign());
    check('unconfigured: webhook returns 503 PAYMENT_PROVIDER_NOT_CONFIGURED', r.status === 503 && r.json?.code === 'PAYMENT_PROVIDER_NOT_CONFIGURED', JSON.stringify(r));
  } else {
    const ok = await post(body, sign());
    check('valid signature over raw body -> 200 {received:true}', ok.status === 200 && ok.json?.received === true, JSON.stringify(ok));
    const wrong = await post(body, sign('whsec_wrong'));
    check('wrong secret -> 400', wrong.status === 400, wrong.status);
    const tampered = await post(body.replace('cus_x', 'cus_y'), sign());
    check('tampered body -> 400', tampered.status === 400, tampered.status);
    const none = await post(body);
    check('missing signature header -> 400', none.status === 400, none.status);
    const old = await post(body, sign(SECRET, Math.floor(Date.now() / 1000) - 3600));
    check('replayed old timestamp -> 400', old.status === 400, old.status);
    const spaced = await post(JSON.stringify(JSON.parse(body), null, 2), sign());
    check('re-serialised body (bytes differ) -> 400', spaced.status === 400, spaced.status);
    const again = await post(body, sign());
    check('same event delivered twice -> 200 both times', again.status === 200, again.status);
  }
  process.exit(results.every(Boolean) ? 0 : 1);
})();

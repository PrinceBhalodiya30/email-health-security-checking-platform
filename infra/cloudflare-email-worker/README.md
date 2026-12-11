# Inbound DMARC via Cloudflare Email Worker

**Not active.** This needs a domain whose DNS is on Cloudflare. Nothing here has been deployed or tested against real Cloudflare; the API side (`POST /api/dmarc-inbound/email`) is covered by local tests.

Flow: reporter MTA → MX (Cloudflare Email Routing) → this Worker → HTTPS `POST /api/dmarc-inbound/email` (multipart `file` = raw MIME, headers `x-domainpulse-inbound-secret`, `x-domainpulse-envelope-to`) → NestJS stores `.eml` → BullMQ `PROCESS_IMPORT` → existing parser → PostgreSQL.

## Requirements (free tier is enough, a domain is not optional)
1. A domain (or a subdomain delegated to a zone) added to a free Cloudflare account with Cloudflare nameservers. **Email Routing only works on a zone you own.** No domain → no public inbound email.
2. Enable Email Routing for that zone/subdomain: Cloudflare adds the MX and SPF records. Use a dedicated receiving subdomain such as `dmarc-in.example.com` so your normal mail is not affected.
3. A public HTTPS URL for the API. For development: `cloudflared tunnel` (free) to expose `localhost:3000`.
4. In `backend/.env`: `DMARC_INBOUND_DOMAIN=dmarc-in.example.com`, `DMARC_INBOUND_WEBHOOK_SECRET=<32+ random chars>`.
5. `npx wrangler secret put INBOUND_SECRET` (same value), set `API_URL` in `wrangler.toml`, `npx wrangler deploy`.
6. Email Routing → Routing rules → "Send to a Worker" → `domainpulse-dmarc-inbound` (catch-all for the subdomain).
7. In the app, generate the domain's reporting address and add `mailto:<address>` to the `rua=` tag at `_dmarc.<your domain>`. Reports from other domains' reporters arrive only after `rua` lists an address on a domain you control (external destination verification applies when the rua domain differs from the reported domain: the receiving domain must publish `<reported>._report._dmarc.<receiving domain> TXT "v=DMARC1"`).

## Limits (from Cloudflare documentation as understood at writing; re-check before relying on them)
Email Routing accepts messages up to 25 MiB; this integration rejects above 10 MiB (same as the API). Workers free plan has a daily request cap and a small CPU budget, which is adequate because the Worker only streams bytes and does no parsing.

/**
 * DomainPulse inbound DMARC Email Worker (Cloudflare Email Routing).
 *
 * Receives each message addressed to a reporting address, forwards the RAW
 * MIME unchanged to the NestJS API over HTTPS, and tells the sender's MTA
 * whether it was accepted. No parsing happens here: attachment extraction,
 * XXE/ZIP-bomb protection and XML parsing stay in the API/worker code.
 *
 * Secrets (never in source): wrangler secret put INBOUND_SECRET
 * Vars (wrangler.toml):      API_URL, e.g. https://api.example.com
 */
const MAX_BYTES = 10 * 1024 * 1024; // must match the API multipart limit

export default {
  async email(message, env) {
    if (!env.INBOUND_SECRET || !env.API_URL) {
      // Misconfiguration: temporary failure so the sender retries later.
      throw new Error('Worker is not configured');
    }
    if (message.rawSize > MAX_BYTES) {
      message.setReject('552 Message too large');
      return;
    }

    const raw = await new Response(message.raw).arrayBuffer();
    if (raw.byteLength > MAX_BYTES) {
      message.setReject('552 Message too large');
      return;
    }

    const form = new FormData();
    form.append('file', new Blob([raw], { type: 'message/rfc822' }), 'inbound.eml');

    const response = await fetch(new URL('/api/dmarc-inbound/email', env.API_URL), {
      method: 'POST',
      headers: {
        'x-domainpulse-inbound-secret': env.INBOUND_SECRET,
        // SMTP envelope recipient (RCPT TO), not the spoofable "To:" header.
        'x-domainpulse-envelope-to': message.to,
        'x-domainpulse-envelope-from': message.from,
      },
      body: form,
      redirect: 'error',
    });

    if (response.ok) return; // 202 accepted or duplicate: accepted either way
    if (response.status === 404) {
      message.setReject('550 Unknown reporting address');
      return;
    }
    if (response.status === 400 || response.status === 413 || response.status === 422) {
      message.setReject('554 Message rejected');
      return;
    }
    // 401/403 (config), 429, 5xx: throw so the failure is temporary and retried.
    throw new Error(`API responded ${response.status}`);
  },
};

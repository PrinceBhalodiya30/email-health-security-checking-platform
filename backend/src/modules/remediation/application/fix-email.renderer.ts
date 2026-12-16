export interface FixEmailStep {
  stepOrder: number;
  title: string;
  location: string | null;
  timing: string | null;
  recordType: string | null;
  host: string | null;
  currentValue: string | null;
  recommendedValue: string | null;
  ttl: string | null;
  copyValue: string | null;
  recordText: string | null;
  instructions?: string[];
}

export interface FixEmailInput {
  domain: string;
  senderName: string | null;
  senderEmail: string;
  note: string | null;
  steps: FixEmailStep[];
  dnsHost: string | null;
}

export interface RenderedFixEmail {
  subject: string;
  textBody: string;
  htmlBody: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Single-line, header-safe text. */
export function sanitizeInline(value: string, max = 120): string {
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, max);
}

const TIMING_LABEL: Record<string, string> = {
  NOW: 'Do now',
  THIS_WEEK: 'This week',
  LATER: 'Later',
};

function appendDnsRecordTable(
  step: FixEmailInput['steps'][number],
  newValue: string,
  text: string[],
  html: string[],
): void {
  const rows: Array<[string, string]> = [
    ['Type', step.recordType ?? ''],
    ['Host / Name', step.host ?? ''],
    ['Current value', step.currentValue ?? '(none - no existing record)'],
    ['New value', newValue],
    ['TTL', step.ttl ?? '3600'],
  ];
  for (const [label, value] of rows) text.push(`   ${label}: ${value}`);
  html.push(
    `<table style="border-collapse:collapse;font-size:13px">${rows
      .map(
        ([label, value]) =>
          `<tr><td style="padding:2px 12px 2px 0;color:#555">${escapeHtml(label)}</td><td style="font-family:monospace;word-break:break-all">${escapeHtml(value)}</td></tr>`,
      )
      .join('')}</table>`,
  );
}

function appendFallbackRecordMeta(
  step: FixEmailInput['steps'][number],
  newValue: string | null,
  text: string[],
  html: string[],
): void {
  const meta: string[] = [];
  if (step.recordType) {
    text.push(`   Type: ${step.recordType}`);
    meta.push(`Type: ${escapeHtml(step.recordType)}`);
  }
  if (step.host) {
    text.push(`   Host / Name: ${step.host}`);
    meta.push(`Host / Name: ${escapeHtml(step.host)}`);
  }
  if (meta.length > 0) {
    html.push(`<p style="margin:4px 0;color:#444">${meta.join(' · ')}</p>`);
  }
  if (newValue) {
    text.push(`   Value: ${newValue}`);
    html.push(
      `<p style="font-family:monospace;word-break:break-all">${escapeHtml(newValue)}</p>`,
    );
  }
}

function appendGuidanceList(
  step: FixEmailInput['steps'][number],
  hasDnsRecord: boolean,
  text: string[],
  html: string[],
): void {
  const guidance = (step.instructions ?? []).filter(
    (line) =>
      line.trim().length > 0 &&
      !line.includes('never modifies your DNS records automatically'),
  );
  if (guidance.length === 0) return;
  const needsExtraNote = guidance.some((g) => g.includes('mta-sts.txt'));
  if (hasDnsRecord && !needsExtraNote) return;

  for (const line of guidance) {
    text.push(`   Action: ${line}`);
  }
  html.push(
    `<ul style="margin:4px 0;padding-left:18px;color:#333">${guidance
      .map((line) => `<li>${escapeHtml(line)}</li>`)
      .join('')}</ul>`,
  );
}

/**
 * Builds the "send these fixes to my developer" email. It contains the exact DNS
 * values (type, host, current value, new value, TTL) for each fix and never
 * claims that anything has been changed. Replies are expected to go to the
 * sender through the Reply-To header.
 */
function appendFixStep(
  step: FixEmailInput['steps'][number],
  text: string[],
  html: string[],
): void {
  const timing = step.timing
    ? (TIMING_LABEL[step.timing] ?? step.timing)
    : null;
  const timingText = timing ? ` [${timing}]` : '';
  const timingHtml = timing ? ` <small>[${escapeHtml(timing)}]</small>` : '';
  const newValue = step.copyValue ?? step.recommendedValue ?? step.recordText;
  const hasDnsRecord = Boolean(step.recordType && step.host && newValue);

  text.push(``, `${step.stepOrder}. ${step.title}${timingText}`);
  html.push(
    `<h3 style="font-size:14px;margin-bottom:4px">${step.stepOrder}. ${escapeHtml(step.title)}${timingHtml}</h3>`,
  );
  if (hasDnsRecord && newValue) {
    appendDnsRecordTable(step, newValue, text, html);
  } else {
    appendFallbackRecordMeta(step, newValue, text, html);
  }
  appendGuidanceList(step, hasDnsRecord, text, html);
  if (step.location) {
    text.push(`   Where: ${step.location}`);
    html.push(
      `<p style="margin:4px 0">Where: ${escapeHtml(step.location)}</p>`,
    );
  }
}

export function renderFixEmail(input: FixEmailInput): RenderedFixEmail {
  const senderLabel = input.senderName
    ? `${sanitizeInline(input.senderName, 80)} (${input.senderEmail})`
    : input.senderEmail;
  const subject = `DNS fixes needed for ${input.domain} (requested by ${sanitizeInline(input.senderName ?? input.senderEmail, 60)})`;

  const text: string[] = [
    `Hi,`,
    ``,
    `${senderLabel} has asked you to apply the email security fixes below for ${input.domain}.`,
    `Nothing has been changed automatically. Reply to this email to reach them directly.`,
  ];
  if (input.dnsHost) {
    text.push(`Their DNS appears to be hosted at: ${input.dnsHost}`);
  }
  if (input.note) {
    text.push(
      ``,
      `Message from ${input.senderName ?? input.senderEmail}:`,
      input.note,
    );
  }
  text.push(``, `FIXES (${input.steps.length})`, `=`.repeat(40));

  const html: string[] = [
    `<p>Hi,</p>`,
    `<p><strong>${escapeHtml(senderLabel)}</strong> has asked you to apply the email security fixes below for <strong>${escapeHtml(input.domain)}</strong>. Nothing has been changed automatically. Reply to this email to reach them directly.</p>`,
  ];
  if (input.dnsHost) {
    html.push(
      `<p>Their DNS appears to be hosted at: ${escapeHtml(input.dnsHost)}</p>`,
    );
  }
  if (input.note) {
    html.push(
      `<blockquote style="border-left:3px solid #ccc;margin:12px 0;padding:4px 12px;white-space:pre-wrap">${escapeHtml(input.note)}</blockquote>`,
    );
  }
  html.push(`<h2 style="font-size:16px">Fixes (${input.steps.length})</h2>`);

  for (const step of input.steps) {
    appendFixStep(step, text, html);
  }

  text.push(
    ``,
    `Replace, do not duplicate: a domain can have only one SPF record and one DMARC record. Keep any existing valid values listed above as "Current value".`,
    `After publishing, the sender can re-run the check in Sendora to confirm each fix.`,
    ``,
    `Sent via Sendora on behalf of ${input.senderEmail}. You are receiving this because they entered your address.`,
  );
  html.push(
    `<p>Replace, do not duplicate: a domain can have only one SPF record and one DMARC record. Keep any existing valid values listed above as &quot;Current value&quot;.</p>`,
    `<p>After publishing, the sender can re-run the check in Sendora to confirm each fix.</p>`,
    `<p style="color:#666;font-size:12px">Sent via Sendora on behalf of ${escapeHtml(input.senderEmail)}. You are receiving this because they entered your address.</p>`,
  );

  return { subject, textBody: text.join('\n'), htmlBody: html.join('\n') };
}

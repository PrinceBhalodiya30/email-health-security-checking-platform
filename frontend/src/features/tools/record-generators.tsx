'use client';

import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, Check, Copy, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { Tabs } from '@/components/ui/tabs';
import { ApiError, apiRequest } from '@/lib/api/client';

type Tab = 'spf' | 'dmarc' | 'mta-sts' | 'tls-rpt';

interface GeneratedRecord {
  recordType: 'TXT';
  host: string;
  fqdn: string | null;
  value: string;
  ttl: number;
  txtChunks: string[];
  warnings: string[];
  notes: string[];
}

interface LookupAnalysis {
  valid: boolean;
  invalidTokens: string[];
  topLevelLookupCount: number;
  totalLookupCount: number;
  lookupLimit: 10;
  exceedsLimit: boolean;
  truncated: boolean;
  voidLookupCount: number;
  loopDetected: boolean;
  loopChain: string[];
  lookupErrors: Array<{ domain: string; reason: string }>;
  breakdown: Array<{ domain: string; depth: number; lookups: number }>;
}

export function splitList(raw: string): string[] {
  return raw
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function errorMessages(error: unknown): string[] {
  if (error instanceof ApiError) return [error.message];
  return [error instanceof Error ? error.message : 'Something went wrong.'];
}

function CopyButton({ text, label }: Readonly<{ text: string; label: string }>) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          })
          .catch(() => setCopied(false));
      }}
    >
      {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
      <span>{copied ? 'Copied' : 'Copy'}</span>
    </Button>
  );
}

function RecordOutput({ record, title = 'Record to publish' }: Readonly<{ record: GeneratedRecord; title?: string }>) {
  return (
    <div className="mt-6 flex flex-col gap-3" data-testid="generated-record">
      <h3 className="text-body font-semibold text-on-surface">{title}</h3>
      <dl className="grid grid-cols-[110px_1fr] gap-x-4 gap-y-2 text-body-sm">
        <dt className="text-on-surface-muted">Type</dt>
        <dd className="font-mono">{record.recordType}</dd>
        <dt className="text-on-surface-muted">Host / Name</dt>
        <dd className="flex flex-wrap items-center gap-2 font-mono">
          <span data-testid="record-host">{record.host}</span>
          <CopyButton text={record.host} label="Copy host" />
          {record.fqdn && <span className="text-on-surface-muted">({record.fqdn})</span>}
        </dd>
        <dt className="text-on-surface-muted">Value</dt>
        <dd className="flex flex-col gap-2">
          <code
            data-testid="record-value"
            className="block break-all rounded-lg bg-surface-muted px-3 py-2 font-mono text-body-sm"
          >
            {record.value}
          </code>
          <div>
            <CopyButton text={record.value} label="Copy value" />
          </div>
        </dd>
        <dt className="text-on-surface-muted">TTL</dt>
        <dd className="font-mono">{record.ttl}</dd>
      </dl>
      {record.txtChunks.length > 1 && (
        <p className="text-caption text-on-surface-subtle">
          This value is longer than 255 characters. Most DNS hosts split it automatically; if yours
          does not, publish it as {record.txtChunks.length} quoted strings in one TXT record.
        </p>
      )}
      {record.warnings.map((w) => (
        <p key={w} className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn-container p-3 text-body-sm text-on-warn-container">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{w}</span>
        </p>
      ))}
      {record.notes.length > 0 && (
        <ul className="list-disc pl-5 text-body-sm text-on-surface-subtle">
          {record.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ErrorList({ error }: Readonly<{ error: unknown }>) {
  if (!error) return null;
  return (
    <Alert variant="error">
      {errorMessages(error).map((m) => (
        <p key={m}>{m}</p>
      ))}
    </Alert>
  );
}

export function LookupReport({ analysis }: Readonly<{ analysis: LookupAnalysis }>) {
  const { totalLookupCount, exceedsLimit } = analysis;
  let tone = 'border-outline-subtle bg-surface';
  if (!analysis.valid || exceedsLimit || analysis.loopDetected) {
    tone = 'border-error/30 bg-error-container text-on-error-container';
  } else if (totalLookupCount >= 8) {
    tone = 'border-warn/30 bg-warn-container text-on-warn-container';
  }

  let summary: string;
  if (!analysis.valid) {
    const invalidDetail = analysis.invalidTokens.length
      ? `: check ${analysis.invalidTokens.join(', ')}`
      : '';
    summary = `Not a valid SPF record${invalidDetail}.`;
  } else if (exceedsLimit) {
    const overflow = analysis.truncated || totalLookupCount > 10 ? '+' : '';
    summary = `${totalLookupCount}${overflow} DNS lookups: over the limit of 10. Receivers will fail SPF with a permanent error.`;
  } else {
    summary = `${totalLookupCount} of 10 allowed DNS lookups used (nested includes counted).`;
  }

  return (
    <div className={`mt-4 rounded-lg border p-4 text-body-sm ${tone}`} data-testid="lookup-report">
      <p className="font-semibold" data-testid="lookup-summary">
        {summary}
      </p>
      {analysis.loopDetected && (
        <p className="mt-1">Include loop detected: {analysis.loopChain.join(' → ')}.</p>
      )}
      {analysis.voidLookupCount > 2 && (
        <p className="mt-1">{analysis.voidLookupCount} includes returned nothing (limit is 2 void lookups).</p>
      )}
      {analysis.breakdown.length > 0 && (
        <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[20rem] text-left text-caption">
          <caption className="sr-only">SPF include breakdown</caption>
          <thead>
            <tr className="border-b border-outline-subtle text-on-surface-muted">
              <th scope="col" className="py-1.5 pr-3 font-semibold">Record</th>
              <th scope="col" className="py-1.5 pr-3 font-semibold">Depth</th>
              <th scope="col" className="py-1.5 font-semibold">Lookups it adds</th>
            </tr>
          </thead>
          <tbody>
            {analysis.breakdown.map((row, i) => (
              <tr key={`${row.domain}-${i}`}>
                <td className="py-0.5 pr-3 font-mono" style={{ paddingLeft: `${row.depth * 12}px` }}>
                  {row.domain}
                </td>
                <td className="py-0.5 pr-3">{row.depth === 0 ? 'this record' : row.depth}</td>
                <td className="py-0.5">{row.lookups}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </div>
  );
}

const SPF_PRESETS: Array<{ label: string; include: string }> = [
  { label: 'Google Workspace', include: '_spf.google.com' },
  { label: 'Microsoft 365', include: 'spf.protection.outlook.com' },
  { label: 'Shopify Email', include: 'shops.shopify.com' },
  { label: 'Mailchimp', include: 'servers.mcsv.net' },
  // Klaviyo needs no root SPF include (its CNAME/NS records handle SPF), and
  // HubSpot uses a per-account include (`<HubID>.spf##.hubspotemail.net`).
];

function SpfTab() {
  const [domain, setDomain] = useState('');
  const [includes, setIncludes] = useState('');
  const [ip4, setIp4] = useState('');
  const [ip6, setIp6] = useState('');
  const [useMx, setUseMx] = useState(false);
  const [useA, setUseA] = useState(false);
  const [policy, setPolicy] = useState<'softfail' | 'fail' | 'neutral'>('softfail');
  const [existing, setExisting] = useState('');

  const generate = useMutation({
    mutationFn: () =>
      apiRequest<{ record: GeneratedRecord & { staticLookupCount: number }; lookupAnalysis: LookupAnalysis | null }>(
        '/tools/records/spf',
        {
          method: 'POST',
          body: {
            ...(domain.trim() ? { domain: domain.trim() } : {}),
            includes: splitList(includes),
            ip4: splitList(ip4),
            ip6: splitList(ip6),
            useMx,
            useA,
            policy,
          },
        },
      ),
  });
  const analyze = useMutation({
    mutationFn: () =>
      apiRequest<{ lookupAnalysis: LookupAnalysis }>('/tools/records/spf/analyze', {
        method: 'POST',
        body: { ...(domain.trim() ? { domain: domain.trim() } : {}), record: existing.trim() },
      }),
  });

  return (
    <div className="flex flex-col gap-8">
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          generate.mutate();
        }}
      >
        <Field label="Your domain (optional)" hint="Used to show the full record name and to detect include loops.">
          <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="yourstore.co.uk" />
        </Field>
        <Field label="Services that send email as you (include domains)" hint="One per line or comma separated, for example _spf.google.com, spf.protection.outlook.com">
          <Textarea rows={3} value={includes} onChange={(e) => setIncludes(e.target.value)} />
        </Field>
        <fieldset className="flex flex-wrap items-center gap-2 border-0 p-0">
          <legend className="sr-only">Add a common sender</legend>
          <span className="text-body-sm text-on-surface-muted">Quick add:</span>
          {SPF_PRESETS.map((preset) => {
            const added = splitList(includes).includes(preset.include);
            return (
              <Button
                key={preset.include}
                type="button"
                size="sm"
                variant="secondary"
                disabled={added}
                title={preset.include}
                onClick={() =>
                  setIncludes((current) => (current.trim() ? `${current.trim()}\n${preset.include}` : preset.include))
                }
              >
                {preset.label}
              </Button>
            );
          })}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="IPv4 addresses / ranges">
            <Input value={ip4} onChange={(e) => setIp4(e.target.value)} placeholder="203.0.113.0/24" />
          </Field>
          <Field label="IPv6 addresses / ranges">
            <Input value={ip6} onChange={(e) => setIp6(e.target.value)} placeholder="2001:db8::/32" />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <fieldset className="flex flex-col gap-2 text-body-sm text-on-surface">
            <legend className="mb-1.5 text-body-sm font-semibold text-on-surface">Also allow</legend>
            <label className="flex min-h-[44px] items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-primary" checked={useMx} onChange={(e) => setUseMx(e.target.checked)} /> Allow my MX servers (mx)</label>
            <label className="flex min-h-[44px] items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-primary" checked={useA} onChange={(e) => setUseA(e.target.checked)} /> Allow my web server (a)</label>
          </fieldset>
          <Field label="Everything else">
            <Select value={policy} onChange={(e) => setPolicy(e.target.value as typeof policy)}>
              <option value="softfail">Soft fail (~all) - recommended</option>
              <option value="fail">Fail (-all)</option>
              <option value="neutral">Neutral (?all)</option>
            </Select>
          </Field>
        </div>
        <div>
          <Button type="submit" disabled={generate.isPending}>
            {generate.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>Generate SPF record</span>
          </Button>
        </div>
        <ErrorList error={generate.error} />
      </form>
      {generate.data && (
        <div>
          <RecordOutput record={generate.data.record} />
          {generate.data.lookupAnalysis ? (
            <LookupReport analysis={generate.data.lookupAnalysis} />
          ) : (
            <p className="mt-3 text-caption text-on-surface-muted">
              Nested lookups could not be counted right now; {generate.data.record.staticLookupCount} lookup(s) are visible in the record itself.
            </p>
          )}
        </div>
      )}

      <section className="border-t border-outline-subtle pt-6">
        <h3 className="text-body font-semibold text-on-surface">Count lookups in an existing SPF record</h3>
        <p className="mt-1 text-body-sm text-on-surface-subtle">
          Paste your current record. We follow every nested include and redirect and tell you if you pass the limit of 10.
        </p>
        <form
          className="mt-3 grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            analyze.mutate();
          }}
        >
          <Textarea
            aria-label="Existing SPF record"
            className="font-mono"
            rows={3}
            value={existing}
            onChange={(e) => setExisting(e.target.value)}
            placeholder="v=spf1 include:_spf.google.com include:shops.shopify.com ~all"
          />
          <div>
            <Button type="submit" variant="secondary" disabled={analyze.isPending || existing.trim() === ''}>
              {analyze.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              <span>Count DNS lookups</span>
            </Button>
          </div>
          <ErrorList error={analyze.error} />
        </form>
        {analyze.data && <LookupReport analysis={analyze.data.lookupAnalysis} />}
      </section>
    </div>
  );
}

function DmarcTab() {
  const [domain, setDomain] = useState('');
  const [policy, setPolicy] = useState<'none' | 'quarantine' | 'reject'>('none');
  const [subPolicy, setSubPolicy] = useState('');
  const [rua, setRua] = useState('');
  const [ruf, setRuf] = useState('');
  const [pct, setPct] = useState('');
  const [adkim, setAdkim] = useState<'r' | 's'>('r');
  const [aspf, setAspf] = useState<'r' | 's'>('r');
  const mutation = useMutation({
    mutationFn: () =>
      apiRequest<{ record: GeneratedRecord }>('/tools/records/dmarc', {
        method: 'POST',
        body: {
          ...(domain.trim() ? { domain: domain.trim() } : {}),
          policy,
          ...(subPolicy ? { subdomainPolicy: subPolicy } : {}),
          rua: splitList(rua),
          ruf: splitList(ruf),
          ...(pct.trim() ? { pct: Number(pct) } : {}),
          adkim,
          aspf,
        },
      }),
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        mutation.mutate();
      }}
    >
      <Field label="Your domain (optional)">
        <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="yourstore.co.uk" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Policy" hint="Start with none (monitor), then quarantine, then reject once reports look clean.">
          <Select value={policy} onChange={(e) => setPolicy(e.target.value as typeof policy)}>
            <option value="none">none - monitor only</option>
            <option value="quarantine">quarantine - send to spam</option>
            <option value="reject">reject - block</option>
          </Select>
        </Field>
        <Field label="Subdomain policy (optional)">
          <Select value={subPolicy} onChange={(e) => setSubPolicy(e.target.value)}>
            <option value="">Same as policy</option>
            <option value="none">none</option>
            <option value="quarantine">quarantine</option>
            <option value="reject">reject</option>
          </Select>
        </Field>
      </div>
      <Field label="Aggregate report address (rua)" hint="Where daily reports are sent. Comma separated for several.">
        <Input value={rua} onChange={(e) => setRua(e.target.value)} placeholder="dmarc@yourstore.co.uk" />
      </Field>
      <Field label="Failure report address (ruf, optional)">
        <Input value={ruf} onChange={(e) => setRuf(e.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Apply to % of mail (pct)" hint="Blank = 100">
          <Input inputMode="numeric" value={pct} onChange={(e) => setPct(e.target.value)} />
        </Field>
        <Field label="DKIM alignment">
          <Select value={adkim} onChange={(e) => setAdkim(e.target.value as 'r' | 's')}>
            <option value="r">Relaxed</option>
            <option value="s">Strict</option>
          </Select>
        </Field>
        <Field label="SPF alignment">
          <Select value={aspf} onChange={(e) => setAspf(e.target.value as 'r' | 's')}>
            <option value="r">Relaxed</option>
            <option value="s">Strict</option>
          </Select>
        </Field>
      </div>
      <div>
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          <span>Generate DMARC record</span>
        </Button>
      </div>
      <ErrorList error={mutation.error} />
      {mutation.data && <RecordOutput record={mutation.data.record} />}
    </form>
  );
}

function MtaStsTab() {
  const [domain, setDomain] = useState('');
  const [mode, setMode] = useState<'testing' | 'enforce' | 'none'>('testing');
  const [mx, setMx] = useState('');
  const mutation = useMutation({
    mutationFn: () =>
      apiRequest<{
        dnsRecord: GeneratedRecord;
        policyFile: { url: string; contentType: string; content: string };
      }>('/tools/records/mta-sts', {
        method: 'POST',
        body: { domain: domain.trim(), mode, mx: splitList(mx) },
      }),
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        mutation.mutate();
      }}
    >
      <Field label="Your domain">
        <Input required value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="yourstore.co.uk" />
      </Field>
      <Field label="Mode" hint="Use testing first; switch to enforce when TLS reports show no problems.">
        <Select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          <option value="testing">testing</option>
          <option value="enforce">enforce</option>
          <option value="none">none (turn off)</option>
        </Select>
      </Field>
      <Field label="Your mail servers (hostnames from your MX records)" hint="One per line or comma separated, for example aspmx.l.google.com">
        <Textarea rows={3} value={mx} onChange={(e) => setMx(e.target.value)} />
      </Field>
      <div>
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          <span>Generate MTA-STS files</span>
        </Button>
      </div>
      <ErrorList error={mutation.error} />
      {mutation.data && (
        <div>
          <RecordOutput record={mutation.data.dnsRecord} title="1. DNS record" />
          <div className="mt-6 flex flex-col gap-2" data-testid="policy-file">
            <h3 className="text-body font-semibold text-on-surface">2. Policy file</h3>
            <p className="text-body-sm text-on-surface-subtle">
              Serve this exactly at <span className="font-mono">{mutation.data.policyFile.url}</span> over HTTPS.
            </p>
            <pre className="overflow-x-auto rounded-lg bg-surface-muted p-3 font-mono text-body-sm" data-testid="policy-content">
              {mutation.data.policyFile.content}
            </pre>
            <div>
              <CopyButton text={mutation.data.policyFile.content} label="Copy policy file" />
            </div>
          </div>
        </div>
      )}
    </form>
  );
}

function TlsRptTab() {
  const [domain, setDomain] = useState('');
  const [rua, setRua] = useState('');
  const mutation = useMutation({
    mutationFn: () =>
      apiRequest<{ record: GeneratedRecord }>('/tools/records/tls-rpt', {
        method: 'POST',
        body: { ...(domain.trim() ? { domain: domain.trim() } : {}), rua: splitList(rua) },
      }),
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        mutation.mutate();
      }}
    >
      <Field label="Your domain (optional)">
        <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="yourstore.co.uk" />
      </Field>
      <Field label="Report destinations" hint="Email addresses or https:// endpoints, comma separated.">
        <Input value={rua} onChange={(e) => setRua(e.target.value)} placeholder="tls-reports@yourstore.co.uk" />
      </Field>
      <div>
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          <span>Generate TLS-RPT record</span>
        </Button>
      </div>
      <ErrorList error={mutation.error} />
      {mutation.data && <RecordOutput record={mutation.data.record} />}
    </form>
  );
}

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'spf', label: 'SPF' },
  { id: 'dmarc', label: 'DMARC' },
  { id: 'mta-sts', label: 'MTA-STS' },
  { id: 'tls-rpt', label: 'TLS-RPT' },
];

export function RecordGenerators() {
  const [tab, setTab] = useState<Tab>('spf');
  return (
    <Card className="mt-8">
      <Tabs
        items={TABS.map((t) => ({ key: t.id, label: t.label }))}
        value={tab}
        onChange={(key) => setTab(key as Tab)}
        label="Record type"
        idPrefix="record-gen"
        className="mb-6"
      />
      <div role="tabpanel" id={`record-gen-panel-${tab}`} aria-labelledby={`record-gen-tab-${tab}`}>
        {tab === 'spf' && <SpfTab />}
        {tab === 'dmarc' && <DmarcTab />}
        {tab === 'mta-sts' && <MtaStsTab />}
        {tab === 'tls-rpt' && <TlsRptTab />}
      </div>
    </Card>
  );
}

'use client';

import { Check, Copy, Download, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Textarea } from '@/components/ui/field';
// Type-only import: the analysis engine (and its Public Suffix List) is loaded on demand in run().
import type { HeaderAnalysis, HeaderWarning } from './analyze';
import { formatDuration } from './format';
import { MAX_INPUT_CHARS } from './parse';

interface AnalysisView {
  analysis: HeaderAnalysis;
  reportText: string;
  reportJson: string;
}

/**
 * PRIVACY: the pasted text lives only in this component's state. It is never
 * sent anywhere (no fetch/XHR), never written to storage, URLs or logs, and
 * is dropped when the page is closed or "Clear" is pressed.
 */

const GENERIC_FAILURE = 'The headers could not be analysed. They may be badly malformed.';

function Tag({ children, tone }: Readonly<{ children: string; tone: 'reported' | 'calculated' }>) {
  return (
    <span
      className={
        tone === 'reported'
          ? 'rounded-full bg-warn-container px-2 py-0.5 text-caption font-semibold text-on-warn-container'
          : 'rounded-full bg-info-container px-2 py-0.5 text-caption font-semibold text-on-info-container'
      }
    >
      {children}
    </span>
  );
}

function ResultPill({ value }: Readonly<{ value: string | null }>) {
  return (
    <span className="rounded bg-surface-subtle px-2 py-0.5 font-mono text-body-sm text-on-surface">
      {value ?? 'not reported'}
    </span>
  );
}

function WarningList({ warnings }: Readonly<{ warnings: HeaderWarning[] }>) {
  if (warnings.length === 0) return null;
  const order = { suspicious: 0, warning: 1, info: 2 } as const;
  const sorted = [...warnings].sort((a, b) => order[a.level] - order[b.level]);
  return (
    <div className="space-y-2" data-testid="header-warnings">
      <h2 className="text-h3 font-semibold text-on-surface">Warnings</h2>
      {sorted.map((w) => (
        <Alert
          key={w.code + w.message}
          variant={w.level === 'suspicious' ? 'error' : w.level === 'warning' ? 'warning' : 'info'}
          title={w.level === 'suspicious' ? 'Suspicious' : w.level === 'warning' ? 'Warning' : 'Note'}
        >
          {w.message}
        </Alert>
      ))}
    </div>
  );
}

function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function Results({ view }: Readonly<{ view: AnalysisView }>) {
  const { analysis, reportText, reportJson } = view;
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  return (
    <div className="space-y-6" data-testid="header-results">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            // Handle rejection locally: an unhandled rejection would reach the global error reporter.
            void navigator.clipboard
              ?.writeText(reportText)
              .then(() => {
                setCopyFailed(false);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              })
              .catch(() => setCopyFailed(true));
          }}
        >
          {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy report'}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => download('email-header-analysis.txt', reportText, 'text/plain')}>
          <Download className="h-4 w-4" aria-hidden="true" /> Download .txt
        </Button>
        <Button size="sm" variant="secondary" onClick={() => download('email-header-analysis.json', reportJson, 'application/json')}>
          <Download className="h-4 w-4" aria-hidden="true" /> Download .json
        </Button>
        <span className="text-caption text-on-surface-muted">The report never includes your raw headers.</span>
        {copyFailed && (
          <span role="status" className="text-caption text-error">
            Copy was blocked by the browser. Use a download instead.
          </span>
        )}
      </div>

      <Alert variant="warning" title="Reported results, not verified results">
        This tool reads what the headers say. It does not look up DNS or check signatures, so a
        &quot;pass&quot; below only means the headers claim a pass. Only trust results written by your own
        receiving mail server.
      </Alert>

      <Card className="space-y-2 p-5">
        <h2 className="text-h3 font-semibold text-on-surface">In plain English</h2>
        <ul className="list-disc space-y-1 pl-5 text-body text-on-surface-subtle">
          {analysis.summary.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Card>

      <WarningList warnings={analysis.warnings} />

      <Card className="space-y-3 p-5">
        <h2 className="text-h3 font-semibold text-on-surface">Authentication</h2>
        <dl className="space-y-3 text-body-sm">
          <div>
            <dt className="flex flex-wrap items-center gap-2 font-semibold text-on-surface">
              SPF <Tag tone="reported">Reported</Tag> <ResultPill value={analysis.spf.reportedResult} />
            </dt>
            <dd className="mt-1 text-on-surface-subtle">
              Checked domain: {analysis.spf.domain ?? 'unknown'}. Alignment with From:{' '}
              <Tag tone="calculated">Calculated</Tag> {analysis.spf.alignment}
            </dd>
          </div>
          <div>
            <dt className="flex flex-wrap items-center gap-2 font-semibold text-on-surface">
              DKIM <Tag tone="reported">Reported</Tag>
            </dt>
            <dd className="mt-1 space-y-1 text-on-surface-subtle">
              {analysis.dkim.signatures.length === 0 && <p>No DKIM-Signature found.</p>}
              {analysis.dkim.signatures.map((s) => (
                <p key={`${s.domain}-${s.selector}`}>
                  d={s.domain ?? '?'} s={s.selector ?? '?'} <ResultPill value={s.reportedResult} /> alignment{' '}
                  <Tag tone="calculated">Calculated</Tag> {s.alignment}
                </p>
              ))}
            </dd>
          </div>
          <div>
            <dt className="flex flex-wrap items-center gap-2 font-semibold text-on-surface">
              DMARC <Tag tone="reported">Reported</Tag> <ResultPill value={analysis.dmarc.reportedResult} />
            </dt>
            <dd className="mt-1 text-on-surface-subtle">
              From SPF/DKIM in these headers <Tag tone="calculated">Calculated</Tag>:
              <br />
              Relaxed alignment (DMARC default): {analysis.dmarc.calculated}
              {analysis.dmarc.passPaths.length > 0 && ` (via ${analysis.dmarc.passPaths.join(' + ')})`}
              <br />
              Strict alignment: {analysis.dmarc.calculatedStrict}
              {analysis.dmarc.passPathsStrict.length > 0 && ` (via ${analysis.dmarc.passPathsStrict.join(' + ')})`}
              <br />
              <span className="text-caption text-on-surface-muted">
                Which one applies depends on the adkim/aspf tags in the domain&apos;s DMARC record, which are not in
                the headers. Look up its _dmarc TXT record to confirm.
              </span>
            </dd>
          </div>
        </dl>
      </Card>

      <Card className="space-y-3 p-5">
        <h2 className="text-h3 font-semibold text-on-surface">Delivery path</h2>
        {analysis.hops.length === 0 ? (
          <p className="text-body-sm text-on-surface-subtle">No Received headers were found.</p>
        ) : (
          <>
            <ol className="space-y-2 text-body-sm">
              {analysis.hops.map((h) => (
                <li key={h.position} className="rounded-lg border border-outline-subtle p-3">
                  <p className="font-semibold text-on-surface">
                    Hop {h.position}: {h.from ?? 'unknown'} → {h.by ?? 'unknown'}
                  </p>
                  <p className="text-on-surface-subtle">
                    {h.protocol ? `Protocol ${h.protocol}. ` : ''}
                    {h.ips.length > 0 ? `IP ${h.ips.join(', ')}. ` : ''}
                    {h.timestamp ? `Time ${h.timestamp.toISOString()}. ` : 'No readable time. '}
                    {h.delaySeconds !== null ? `Delay ${formatDuration(h.delaySeconds)}.` : ''}
                    {h.clockSkew ? 'Clock appears out of step.' : ''}
                  </p>
                </li>
              ))}
            </ol>
            {analysis.totalDelaySeconds !== null && (
              <p className="text-body-sm font-semibold text-on-surface">
                Total delivery time: {formatDuration(analysis.totalDelaySeconds)}
              </p>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

export function HeaderAnalyzer() {
  const [input, setInput] = useState('');
  const [view, setView] = useState<AnalysisView | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function run() {
    setFailure(null);
    setBusy(true);
    try {
      // Local chunk only (same origin static JS); no request carries the pasted text.
      const engine = await import('./analyze');
      const analysis = engine.analyzeHeaders(input);
      setView({
        analysis,
        reportText: analysis.ok ? engine.buildReportText(analysis) : '',
        reportJson: analysis.ok ? engine.buildReportJson(analysis) : '',
      });
    } catch {
      // Never surface or log the exception: it could echo pasted content.
      setView(null);
      setFailure(GENERIC_FAILURE);
    } finally {
      setBusy(false);
    }
  }

  function clear() {
    setInput('');
    setView(null);
    setFailure(null);
  }

  return (
    <div className="mt-8 space-y-6">
      <Alert variant="info" title="Your headers stay in your browser">
        Analysis runs entirely on this page. Nothing you paste is uploaded, stored or sent to any
        server or AI service.
      </Alert>

      <Field
        label="Raw email headers"
        hint={`Paste the full original headers ("Show original" in Gmail, "View message source" in Outlook). Up to ${Math.round(MAX_INPUT_CHARS / 1024)} KB.`}
      >
        <Textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          rows={12}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          className="font-mono text-body-sm"
          placeholder={'Received: from mail.example.com ...\nAuthentication-Results: mx.example.net; spf=pass ...\nFrom: Sender <sender@example.com>'}
        />
      </Field>

      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void run()} loading={busy} disabled={input.trim() === ''}>
          Analyse headers
        </Button>
        <Button variant="secondary" onClick={clear} disabled={input === '' && !view}>
          <Trash2 className="h-4 w-4" aria-hidden="true" /> Clear
        </Button>
      </div>

      {failure && <Alert variant="error">{failure}</Alert>}
      {view && !view.analysis.ok && <WarningList warnings={view.analysis.warnings} />}
      {view?.analysis.ok && <Results view={view} />}
    </div>
  );
}

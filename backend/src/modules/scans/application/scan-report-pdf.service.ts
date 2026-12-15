import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import {
  PublicScanCheckView,
  PublicScanReportView,
} from '../../public-scans/domain/public-scan.entity';

/** Hard limits so externally-sourced data can never produce a huge file. */
const MAX_PAGES = 25;
const MAX_CHECKS = 40;
const MAX_FINDINGS = 60;
const MAX_RECOMMENDATIONS = 12;
const MAX_OBSERVED_CHARS = 240;
const MAX_TEXT_CHARS = 600;

const PAGE_MARGIN = 48;
const FOOTER_RESERVE = 36;

type DisplayStatus = 'PASS' | 'WARNING' | 'FAIL' | 'NOT_ASSESSED' | 'INFO';

const STATUS_COLOURS: Record<DisplayStatus, string> = {
  PASS: '#15803d',
  WARNING: '#b45309',
  FAIL: '#b91c1c',
  NOT_ASSESSED: '#475569',
  INFO: '#1d4ed8',
};

export interface RenderScanReportOptions {
  /** Injected for deterministic tests. */
  now?: Date;
  /** Compression is disabled in tests so text can be asserted on. */
  compress?: boolean;
}

/**
 * Strips control characters and anything the built-in PDF fonts cannot encode
 * (WinAnsi/Latin-1), collapses whitespace and truncates. Used for every string
 * that originates from DNS or scan data.
 */
export function sanitisePdfText(
  value: string | null | undefined,
  maxChars: number,
): string {
  if (!value) return '';

  const cleaned = String(value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/[^ -~\u00a0-\u00ff]/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxChars
    ? `${cleaned.slice(0, Math.max(0, maxChars - 3))}...`
    : cleaned;
}

/** Maps stored check statuses to the five distinct labels shown to users. */
export function toDisplayStatus(raw: string): string {
  switch (raw) {
    case 'PASS':
      return 'PASS';
    case 'WARN':
    case 'WARNING':
      return 'WARNING';
    case 'FAIL':
      return 'FAIL';
    case 'NOT_ASSESSED':
      return 'NOT_ASSESSED';
    case 'INFO':
      return 'INFO';
    default:
      // Unknown values are never presented as a pass.
      return 'NOT_ASSESSED';
  }
}

/** Filename-safe slug of the domain. */
export function sanitiseFileNamePart(value: string): string {
  let slug = value
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/\.{2,}/g, '.');
  let start = 0;
  let end = slug.length;
  while (start < end && (slug[start] === '-' || slug[start] === '.')) start++;
  while (end > start && (slug[end - 1] === '-' || slug[end - 1] === '.')) end--;
  slug = slug.slice(start, end).slice(0, 80);
  return slug || 'report';
}

@Injectable()
export class ScanReportPdfService {
  buildFileName(domain: string, date: Date = new Date()): string {
    return `sendora-${sanitiseFileNamePart(domain)}-${date
      .toISOString()
      .slice(0, 10)}.pdf`;
  }

  render(
    report: PublicScanReportView,
    options: RenderScanReportOptions = {},
  ): Promise<Buffer> {
    const now = options.now ?? new Date();
    const doc = new PDFDocument({
      size: 'A4',
      margins: {
        top: PAGE_MARGIN,
        left: PAGE_MARGIN,
        right: PAGE_MARGIN,
        bottom: PAGE_MARGIN + FOOTER_RESERVE,
      },
      bufferPages: true,
      compress: options.compress ?? true,
      info: {
        Title: `Sendora email health report - ${sanitisePdfText(report.domain, 100)}`,
        Producer: 'Sendora',
        Creator: 'Sendora',
      },
    });

    const chunks: Buffer[] = [];
    return new Promise<Buffer>((resolve, reject) => {
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      try {
        this.draw(doc, report, now);
        doc.end();
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private draw(
    doc: PDFKit.PDFDocument,
    report: PublicScanReportView,
    now: Date,
  ): void {
    const contentWidth = doc.page.width - PAGE_MARGIN * 2;
    const bottomLimit = () => doc.page.height - PAGE_MARGIN - FOOTER_RESERVE;
    let truncated = false;

    /** Starts a new page unless the page cap is reached. */
    const ensureSpace = (height: number): boolean => {
      if (truncated) return false;
      if (doc.y + height <= bottomLimit()) return true;
      if (doc.bufferedPageRange().count >= MAX_PAGES) {
        truncated = true;
        return false;
      }
      doc.addPage();
      return true;
    };

    const heading = (text: string) => {
      if (!ensureSpace(48)) return;
      doc.moveDown(0.8);
      doc.font('Helvetica-Bold').fontSize(13).fillColor('#0f172a');
      doc.text(text, PAGE_MARGIN, doc.y, { width: contentWidth });
      doc
        .moveTo(PAGE_MARGIN, doc.y + 2)
        .lineTo(PAGE_MARGIN + contentWidth, doc.y + 2)
        .strokeColor('#cbd5e1')
        .stroke();
      doc.moveDown(0.5);
    };

    const paragraph = (
      text: string,
      opts: { size?: number; colour?: string; bold?: boolean } = {},
    ) => {
      if (!text) return;
      doc
        .font(opts.bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(opts.size ?? 10)
        .fillColor(opts.colour ?? '#1e293b');
      const h = doc.heightOfString(text, { width: contentWidth });
      if (!ensureSpace(Math.min(h, 120))) return;
      doc.text(text, PAGE_MARGIN, doc.y, { width: contentWidth });
    };

    // Title block
    doc.font('Helvetica-Bold').fontSize(20).fillColor('#0f172a');
    doc.text('Email Health & Security Report', PAGE_MARGIN, PAGE_MARGIN, {
      width: contentWidth,
    });
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#1d4ed8');
    doc.text(sanitisePdfText(report.domain, 120), { width: contentWidth });
    const scanDate = report.completedAt ?? report.requestedAt;
    doc.font('Helvetica').fontSize(10).fillColor('#475569');
    doc.text(
      `Scan date (UTC): ${sanitisePdfText(scanDate, 40)}   |   Scan ID: ${sanitisePdfText(report.scanId, 40)}${
        report.rulesVersion
          ? `   |   Rules: ${sanitisePdfText(report.rulesVersion, 20)}`
          : ''
      }`,
      { width: contentWidth },
    );
    doc.text(`Scan status: ${sanitisePdfText(report.status, 20)}`, {
      width: contentWidth,
    });

    // Scores
    heading('Scores');
    const fmt = (v: number | null) => (v === null ? 'Not scored' : `${v}/100`);
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a');
    doc.text(
      `Overall: ${fmt(report.scores.total)}   Grade: ${sanitisePdfText(report.scores.grade, 4) || 'n/a'}`,
      PAGE_MARGIN,
      doc.y,
      { width: contentWidth },
    );
    doc.font('Helvetica').fontSize(10);
    doc.text(
      `Delivery health: ${fmt(report.scores.delivery)}   Security: ${fmt(report.scores.security)}`,
      { width: contentWidth },
    );
    if (report.scores.scoreExplanation) {
      doc.moveDown(0.3);
      paragraph(sanitisePdfText(report.scores.scoreExplanation, 800), {
        colour: '#475569',
      });
    }
    if (report.notice) {
      doc.moveDown(0.3);
      paragraph(`Note: ${sanitisePdfText(report.notice, 600)}`, {
        colour: '#b45309',
      });
    }

    // Status summary (counts per distinct status)
    const counts: Record<string, number> = {};
    for (const c of report.checks) {
      const s = toDisplayStatus(c.status);
      counts[s] = (counts[s] ?? 0) + 1;
    }
    doc.moveDown(0.3);
    paragraph(
      `Checks: ${(['PASS', 'WARNING', 'FAIL', 'NOT_ASSESSED', 'INFO'] as const)
        .map((s) => `${counts[s] ?? 0} ${s}`)
        .join('  |  ')}`,
      { bold: true, size: 9 },
    );

    // Check table
    heading('Check results');
    this.drawChecks(doc, report.checks, contentWidth, ensureSpace);

    // Findings
    heading('Findings');
    if (report.findings.length === 0) {
      paragraph('No findings were recorded for this scan.');
    }
    for (const f of report.findings.slice(0, MAX_FINDINGS)) {
      const checkSuffix = f.checkType
        ? ` (${sanitisePdfText(f.checkType, 30)})`
        : '';
      const title = `[${sanitisePdfText(f.severity, 12).toUpperCase()}] ${sanitisePdfText(f.title, 200)}${checkSuffix}`;
      paragraph(title, { bold: true });
      if (f.detail) paragraph(sanitisePdfText(f.detail, MAX_TEXT_CHARS));
      doc.moveDown(0.3);
    }
    if (report.findings.length > MAX_FINDINGS) {
      paragraph(
        `${report.findings.length - MAX_FINDINGS} further finding(s) omitted. See the online report.`,
        { colour: '#475569' },
      );
    }

    // Recommendations
    heading('Top recommendations');
    if (report.recommendations.length === 0) {
      paragraph('No recommendations were generated for this scan.');
    }
    report.recommendations.slice(0, MAX_RECOMMENDATIONS).forEach((r, i) => {
      paragraph(
        `${i + 1}. ${sanitisePdfText(r.title, 200)} [${sanitisePdfText(r.severity, 10)}]`,
        { bold: true },
      );
      paragraph(`Why: ${sanitisePdfText(r.reason, MAX_TEXT_CHARS)}`);
      paragraph(
        `Action: ${sanitisePdfText(r.suggestedAction, MAX_TEXT_CHARS)}`,
      );
      if (r.limitationsOrPrerequisites) {
        paragraph(
          `Before you start: ${sanitisePdfText(r.limitationsOrPrerequisites, MAX_TEXT_CHARS)}`,
          { colour: '#475569' },
        );
      }
      doc.moveDown(0.3);
    });

    if (truncated) {
      doc.font('Helvetica-Oblique').fontSize(9).fillColor('#b91c1c');
      doc.text(
        'This PDF was truncated to keep it a reasonable size. See the online report for full details.',
        PAGE_MARGIN,
        doc.page.height - PAGE_MARGIN - FOOTER_RESERVE - 12,
        { width: contentWidth, lineBreak: false },
      );
    }

    // Footer + page numbers on every buffered page
    const range = doc.bufferedPageRange();
    const generated = now.toISOString().replace('.000', '');
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const prevBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      const y = doc.page.height - PAGE_MARGIN - 20;
      doc.font('Helvetica').fontSize(7.5).fillColor('#64748b');
      doc.text(
        `Generated ${generated} (UTC). Results reflect the DNS records observed at scan time and are not a guarantee of deliverability or security. Checks marked NOT_ASSESSED were not performed or could not be evaluated.`,
        PAGE_MARGIN,
        y,
        { width: contentWidth, lineBreak: true, height: 22 },
      );
      doc.text(`Page ${i + 1} of ${range.count}`, PAGE_MARGIN, y + 24, {
        width: contentWidth,
        align: 'right',
        lineBreak: false,
      });
      doc.page.margins.bottom = prevBottom;
    }
  }

  private formatCheckDetails(check: PublicScanCheckView): string {
    const scoreReasonSuffix = check.scoreReason
      ? `: ${sanitisePdfText(check.scoreReason, 200)}`
      : '';
    return [
      sanitisePdfText(check.summary, MAX_TEXT_CHARS),
      check.observedValue
        ? `Observed: ${sanitisePdfText(check.observedValue, MAX_OBSERVED_CHARS)}`
        : '',
      check.errorReason
        ? `Reason: ${sanitisePdfText(check.errorReason, 200)}`
        : '',
      check.includedInScore === false
        ? `Not included in score${scoreReasonSuffix}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private drawChecks(
    doc: PDFKit.PDFDocument,
    checks: PublicScanCheckView[],
    contentWidth: number,
    ensureSpace: (h: number) => boolean,
  ): void {
    const cols = [
      { x: PAGE_MARGIN, w: 90, label: 'Check' },
      { x: PAGE_MARGIN + 90, w: 80, label: 'Status' },
      { x: PAGE_MARGIN + 170, w: 55, label: 'Score' },
      { x: PAGE_MARGIN + 225, w: contentWidth - 225, label: 'Details' },
    ];
    const header = () => {
      if (!ensureSpace(24)) return;
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#0f172a');
      for (const c of cols) doc.text(c.label, c.x, y, { width: c.w - 4 });
      doc.y = y + 14;
    };
    header();

    for (const check of checks.slice(0, MAX_CHECKS)) {
      const status = toDisplayStatus(check.status);
      const details = this.formatCheckDetails(check);
      const score =
        check.score === null || check.maxScore === null
          ? '-'
          : `${check.score}/${check.maxScore}`;

      doc.font('Helvetica').fontSize(8.5);
      const rowHeight =
        Math.max(
          doc.heightOfString(details || ' ', { width: cols[3].w - 4 }),
          doc.heightOfString(sanitisePdfText(check.checkType, 40), {
            width: cols[0].w - 4,
          }),
          12,
        ) + 6;
      const pagesBefore = doc.bufferedPageRange().count;
      if (!ensureSpace(rowHeight)) return;
      if (doc.bufferedPageRange().count !== pagesBefore) header();
      const y = doc.y;
      doc.font('Helvetica-Bold').fillColor('#0f172a');
      doc.text(sanitisePdfText(check.checkType, 40), cols[0].x, y, {
        width: cols[0].w - 4,
      });
      doc
        .font('Helvetica-Bold')
        .fillColor(STATUS_COLOURS[status as DisplayStatus] ?? '#475569');
      doc.text(status, cols[1].x, y, { width: cols[1].w - 4 });
      doc.font('Helvetica').fillColor('#1e293b');
      doc.text(score, cols[2].x, y, { width: cols[2].w - 4 });
      doc.text(details, cols[3].x, y, { width: cols[3].w - 4 });
      doc.y = y + rowHeight;
      doc
        .moveTo(PAGE_MARGIN, doc.y - 2)
        .lineTo(PAGE_MARGIN + contentWidth, doc.y - 2)
        .strokeColor('#e2e8f0')
        .stroke();
    }
    if (checks.length > MAX_CHECKS) {
      doc.font('Helvetica').fontSize(9).fillColor('#475569');
      doc.text(
        `${checks.length - MAX_CHECKS} further check(s) omitted.`,
        PAGE_MARGIN,
        doc.y,
        { width: contentWidth },
      );
    }
  }
}

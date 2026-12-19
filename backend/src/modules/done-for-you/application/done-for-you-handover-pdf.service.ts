import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import {
  sanitiseFileNamePart,
  sanitisePdfText,
} from '../../scans/application/scan-report-pdf.service';
import type { CompletionReport } from '../domain/completion-report';

const PAGE_MARGIN = 48;
const FOOTER_RESERVE = 36;
const MAX_PAGES = 12;

const STATUS_COLOURS: Record<string, string> = {
  FAIL: '#b91c1c',
  WARNING: '#b45309',
  NOT_ASSESSED: '#475569',
  ADDED: '#15803d',
  CHANGED: '#b45309',
  REMOVED: '#b91c1c',
};

/**
 * Handover PDF for a completed Done for You job. It renders the completion report that was
 * frozen when the job was marked done, so the PDF can never disagree with what the customer saw
 * and later scans cannot change it. All strings are sanitised for the built-in PDF fonts.
 */
@Injectable()
export class DoneForYouHandoverPdfService {
  buildFileName(domain: string, date: Date = new Date()): string {
    return `handover-${sanitiseFileNamePart(domain)}-${date
      .toISOString()
      .slice(0, 10)}.pdf`;
  }

  render(
    report: CompletionReport,
    options: { compress?: boolean } = {},
  ): Promise<Buffer> {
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
        Title: `Done for You handover - ${sanitisePdfText(report.domain, 100)}`,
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
        this.draw(doc, report);
        this.footers(doc, report);
        doc.end();
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private draw(doc: PDFKit.PDFDocument, report: CompletionReport): void {
    const width = doc.page.width - PAGE_MARGIN * 2;
    const bottom = () => doc.page.height - PAGE_MARGIN - FOOTER_RESERVE;
    let full = false;
    const space = (h: number): boolean => {
      if (full) return false;
      if (doc.y + h <= bottom()) return true;
      if (doc.bufferedPageRange().count >= MAX_PAGES) {
        full = true;
        return false;
      }
      doc.addPage();
      return true;
    };
    const heading = (t: string) => {
      if (!space(40)) return;
      doc.moveDown(0.8);
      doc.font('Helvetica-Bold').fontSize(13).fillColor('#0f172a');
      doc.text(t, PAGE_MARGIN, doc.y, { width });
      doc.moveDown(0.3);
    };
    const text = (
      t: string,
      o: { bold?: boolean; colour?: string; size?: number } = {},
    ) => {
      if (!t) return;
      doc
        .font(o.bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(o.size ?? 10)
        .fillColor(o.colour ?? '#1e293b');
      if (!space(Math.min(doc.heightOfString(t, { width }), 100))) return;
      doc.text(t, PAGE_MARGIN, doc.y, { width });
    };
    const bullet = (t: string, colour?: string) => text(`- ${t}`, { colour });
    const clean = (v: string | null | undefined, n = 300) =>
      sanitisePdfText(v, n);

    doc.font('Helvetica-Bold').fontSize(20).fillColor('#0f172a');
    doc.text('Done for You handover report', PAGE_MARGIN, PAGE_MARGIN, {
      width,
    });
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#1d4ed8');
    doc.text(clean(report.domain, 120), { width });
    doc.font('Helvetica').fontSize(10).fillColor('#475569');
    doc.text(`Completed (UTC): ${clean(report.generatedAt, 40)}`, { width });

    heading('Summary');
    text(clean(report.summary, 600));

    heading('Before and after');
    const fmt = (s: CompletionReport['before']) =>
      s
        ? `${s.score ?? 'not scored'}${s.grade ? ` (grade ${clean(s.grade, 4)})` : ''}`
        : 'not recorded';
    text(`Before: ${fmt(report.before)}    After: ${fmt(report.after)}`);
    if (report.scoreChange !== null) {
      text(
        `Change: ${report.scoreChange > 0 ? '+' : ''}${report.scoreChange}`,
        { bold: true },
      );
    }

    heading('Fixes we agreed');
    if (report.agreedFixes.length === 0) text('None recorded.');
    report.agreedFixes.forEach((f) => bullet(clean(f)));
    if (report.fixPlanSteps.length > 0) {
      heading('Fix plan steps');
      report.fixPlanSteps.forEach((f) => bullet(clean(f)));
    }

    heading('Sending platforms');
    if (!report.platformEvidence) {
      text('Platform evidence was not recorded for this report.', {
        colour: '#475569',
      });
    } else if (report.platformEvidence.length === 0) {
      text('No sending platforms were recorded for this order.');
    }
    for (const p of report.platformEvidence ?? []) {
      bullet(
        `${clean(p.platform, 40)}: ${
          p.note ? clean(p.note, 500) : 'No evidence recorded by our team.'
        }`,
        p.note ? undefined : STATUS_COLOURS.NOT_ASSESSED,
      );
    }

    heading('DNS changes seen between the two scans');
    if (!report.dnsEvidence) {
      text('A DNS comparison was not recorded for this report.', {
        colour: '#475569',
      });
    } else {
      text(clean(report.dnsEvidence.note, 400), { colour: '#475569', size: 9 });
      if (report.dnsEvidence.changes.length === 0) {
        text('No DNS record differences were observed between the scans.');
      }
      for (const c of report.dnsEvidence.changes) {
        text(`${c.change}  ${clean(c.type, 10)}  ${clean(c.name, 120)}`, {
          bold: true,
          colour: STATUS_COLOURS[c.change],
          size: 9,
        });
        if (c.before.length)
          text(`  Before: ${c.before.map((v) => clean(v)).join(' | ')}`, {
            size: 8,
          });
        if (c.after.length)
          text(`  After:  ${c.after.map((v) => clean(v)).join(' | ')}`, {
            size: 8,
          });
      }
      if (report.dnsEvidence.truncated)
        text('The list was shortened.', { size: 8 });
    }

    if (report.appliedChanges?.length) {
      heading('DNS edits we made');
      for (const a of report.appliedChanges) {
        text(
          `${clean(a.action, 40)}${a.service ? ` (${clean(a.service, 30)})` : ''}  ${a.at.slice(0, 10)}`,
          { bold: true, size: 9 },
        );
        for (const r of a.records) {
          text(
            `  ${clean(r.op, 10)} ${clean(r.type, 10)} ${clean(r.name, 120)}`,
            {
              size: 8,
            },
          );
          if (r.before) text(`    Before: ${clean(r.before)}`, { size: 8 });
          if (r.after) text(`    After:  ${clean(r.after)}`, { size: 8 });
        }
      }
    }

    heading('Still outstanding');
    if (!report.outstanding) {
      text('Outstanding items were not recorded for this report.', {
        colour: '#475569',
      });
    } else if (report.outstanding.items.length === 0) {
      text(
        'The after-scan recorded no warnings, failures or unassessed checks.',
      );
    }
    for (const i of report.outstanding?.items ?? []) {
      bullet(
        `[${i.status}] ${clean(i.checkType, 40)}${i.summary ? `: ${clean(i.summary, 240)}` : ''}`,
        STATUS_COLOURS[i.status],
      );
    }
    if (report.outstanding?.truncated)
      text('The list was shortened.', { size: 8 });
    text(
      'NOT_ASSESSED means a check could not be run; it is not a pass. Some steps may also need confirming inside your sending platform.',
      { colour: '#475569', size: 9 },
    );

    if (report.teamNotes) {
      heading('Notes from our team');
      text(clean(report.teamNotes, 1500));
    }

    heading('What this does not cover');
    text(
      'Done for You is a one-time service and does not include ongoing monitoring. We run one follow-up scan about 7 days after completion. We will never ask for your passwords, API keys or recovery codes.',
      { size: 9, colour: '#475569' },
    );
    if (full)
      text('This report was shortened to fit the page limit.', { size: 8 });
  }

  private footers(doc: PDFKit.PDFDocument, report: CompletionReport): void {
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.font('Helvetica').fontSize(8).fillColor('#64748b');
      doc.text(
        `${sanitisePdfText(report.domain, 80)}  |  Page ${i + 1} of ${range.count}`,
        PAGE_MARGIN,
        doc.page.height - PAGE_MARGIN,
        {
          width: doc.page.width - PAGE_MARGIN * 2,
          align: 'center',
          lineBreak: false,
        },
      );
    }
  }
}

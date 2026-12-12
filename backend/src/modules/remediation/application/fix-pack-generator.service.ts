import { Inject, Injectable } from '@nestjs/common';
import {
  STORAGE_PORT,
  StorageObjectMetadata,
  StoragePort,
} from '../../../infrastructure/storage/storage.port';
import {
  FixPlanDomain,
  SupportedArtifactFormat,
  UnsupportedArtifactFormatError,
} from '../domain/fix-wizard.types';

export interface GeneratedFixPackArtifact {
  format: SupportedArtifactFormat;
  artifactType: 'DNS_RECORDS_TXT' | 'CSV_RECORDS' | 'JSON_EXPORT';
  fileName: string;
  mimeType: string;
  storage: StorageObjectMetadata;
  expiresAt: Date;
}

const FORMAT_MAP: Record<
  SupportedArtifactFormat,
  {
    artifactType: 'DNS_RECORDS_TXT' | 'CSV_RECORDS' | 'JSON_EXPORT';
    ext: string;
    mimeType: string;
  }
> = {
  TXT: {
    artifactType: 'DNS_RECORDS_TXT',
    ext: 'txt',
    mimeType: 'text/plain; charset=utf-8',
  },
  CSV: {
    artifactType: 'CSV_RECORDS',
    ext: 'csv',
    mimeType: 'text/csv; charset=utf-8',
  },
  JSON: {
    artifactType: 'JSON_EXPORT',
    ext: 'json',
    mimeType: 'application/json; charset=utf-8',
  },
};

@Injectable()
export class FixPackGeneratorService {
  constructor(
    @Inject(STORAGE_PORT)
    private readonly storage: StoragePort,
  ) {}

  async generateAndStore(
    userId: string,
    plan: FixPlanDomain,
    format: string,
    ttlHours = 24 * 7,
  ): Promise<GeneratedFixPackArtifact> {
    if (format !== 'TXT' && format !== 'CSV' && format !== 'JSON') {
      throw new UnsupportedArtifactFormatError(format);
    }

    const spec = FORMAT_MAP[format];
    const buffer = this.renderBuffer(plan, format);
    const fileName = `fix-pack-${plan.domain.replace(/[^a-z0-9.-]/gi, '_')}.${spec.ext}`;
    const storageKey = `user-${userId}/plan-${plan.id}/fix-pack.${spec.ext}`;

    const storage = await this.storage.putObject({
      storageKey,
      content: buffer,
      contentType: spec.mimeType,
    });

    return {
      format,
      artifactType: spec.artifactType,
      fileName,
      mimeType: spec.mimeType,
      storage,
      expiresAt: new Date(Date.now() + ttlHours * 3600 * 1000),
    };
  }

  renderBuffer(plan: FixPlanDomain, format: SupportedArtifactFormat): Buffer {
    if (format === 'JSON') {
      return Buffer.from(JSON.stringify(plan, null, 2), 'utf8');
    }

    if (format === 'CSV') {
      const header =
        'stepOrder,checkType,timing,status,title,location,recordText';
      const rows = plan.steps.map((s) =>
        [
          s.stepOrder,
          s.checkType,
          s.timing,
          s.status,
          s.title,
          s.location,
          s.recordText ?? '',
        ]
          .map((cell) => csvCell(cell))
          .join(','),
      );
      return Buffer.from([header, ...rows].join('\r\n'), 'utf8');
    }

    const lines: string[] = [
      `Email Health & Security Fix Pack — ${plan.domain}`,
      `Source Scan: ${plan.sourceScanId}`,
      `Generated: ${plan.createdAt.toISOString()}`,
      'NOTE: DNS records are never modified automatically. Review prerequisites before editing DNS.',
      '',
    ];

    for (const step of plan.steps) {
      lines.push(
        `[${step.stepOrder}] ${step.checkType} (${step.timing}) — ${step.title}`,
        `Location: ${step.location}`,
        `Risk: ${step.risk}`,
      );
      if (step.recordText) {
        lines.push(`Suggested Record: ${step.recordText}`);
      }
      lines.push(`Instructions: ${step.instructions.join(' ')}`);
      if (step.providerInstructions && step.providerInstructions.length > 0) {
        lines.push('DNS provider steps:');
        step.providerInstructions.forEach((line, i) =>
          lines.push(`  ${i + 1}. ${line}`),
        );
      }
      lines.push('');
    }

    return Buffer.from(lines.join('\n'), 'utf8');
  }

  /** Renders a pack for direct download (no storage round trip). */
  render(
    plan: FixPlanDomain,
    format: string,
  ): { buffer: Buffer; fileName: string; mimeType: string } {
    const key = format.toUpperCase();
    if (key !== 'TXT' && key !== 'CSV' && key !== 'JSON') {
      throw new UnsupportedArtifactFormatError(format);
    }
    const spec = FORMAT_MAP[key];
    return {
      buffer: this.renderBuffer(plan, key),
      fileName: `fix-pack-${plan.domain.replace(/[^a-z0-9.-]/gi, '_')}.${spec.ext}`,
      mimeType: spec.mimeType,
    };
  }
}

/**
 * CSV cell writer. Values starting with = + - @ tab or CR are prefixed with a
 * single quote so spreadsheet apps treat them as text (formula injection),
 * and every text cell is quoted with embedded quotes doubled so commas,
 * quotes and newlines stay inside the cell.
 */
export function csvCell(value: string | number | null | undefined): string {
  if (typeof value === 'number') return String(value);
  let text = value ?? '';
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

import { Injectable } from '@nestjs/common';
import {
  CheckerResult,
  ScannerCheckType,
} from '../../scanner/domain/scanner.types';

export interface MonitoredObservationSnapshot {
  [checkType: string]: {
    status: string;
    normalizedValue: string | null;
  };
}

export type MonitoringFindingClassification =
  | 'CONFIRMED_CHANGE'
  | 'SECURITY_DEGRADATION'
  | 'SECURITY_IMPROVEMENT'
  | 'TEMPORARY_LOOKUP_FAILURE'
  | 'ASSESSMENT_UNAVAILABLE';

export interface DetectedMonitoringChange {
  checkType: ScannerCheckType;
  previousStatus: string | null;
  newStatus: string;
  previousValue: string | null;
  newValue: string | null;
  kind: 'DEGRADED' | 'RECOVERED' | 'MODIFIED';
  classification: MonitoringFindingClassification;
}

export interface AvailabilityGapObservation {
  checkType: ScannerCheckType;
  status: 'ERROR' | 'NOT_ASSESSED';
  classification: 'TEMPORARY_LOOKUP_FAILURE' | 'ASSESSMENT_UNAVAILABLE';
  reason: string | null;
}

const MONITORED_CHECKS = new Set<ScannerCheckType>([
  'MX',
  'SPF',
  'DKIM',
  'DMARC',
  'MTA_STS',
  'TLS_RPT',
  'DNSSEC',
  'CAA',
  'BLOCKLISTS',
  'LOOKALIKE_DOMAINS',
  'FORGOTTEN_SERVICES',
  'DOMAIN_EXPIRY',
  'TLS_CERTIFICATE',
]);

@Injectable()
export class MonitoringChangeDetectorService {
  normalizeObservedValue(
    checkType: ScannerCheckType,
    observedValue: string | null,
  ): string | null {
    if (!observedValue) {
      return null;
    }

    const collapsed = observedValue.trim().replaceAll(/\s+/g, ' ');
    if (
      checkType === 'MX' ||
      checkType === 'CAA' ||
      checkType === 'LOOKALIKE_DOMAINS' ||
      checkType === 'FORGOTTEN_SERVICES'
    ) {
      // Order of multiple records/items with equal semantics is normalized
      return collapsed
        .split(',')
        .map((part) => part.trim().toLowerCase())
        .filter((part) => part.length > 0)
        .sort((a, b) => a.localeCompare(b))
        .join(', ');
    }

    if (
      checkType === 'SPF' ||
      checkType === 'DMARC' ||
      checkType === 'TLS_RPT' ||
      checkType === 'MTA_STS' ||
      checkType === 'DKIM' ||
      checkType === 'DNSSEC'
    ) {
      return collapsed.toLowerCase();
    }

    return collapsed;
  }

  buildSnapshot(
    results: CheckerResult[],
    previous: MonitoredObservationSnapshot | null,
  ): MonitoredObservationSnapshot {
    const next: MonitoredObservationSnapshot = { ...(previous ?? {}) };

    for (const r of results) {
      if (!MONITORED_CHECKS.has(r.checkType)) {
        continue;
      }
      // Never overwrite a valid previous observation when a provider/DNS lookup timed out or errored
      if (r.logicalStatus === 'ERROR' || r.logicalStatus === 'NOT_ASSESSED') {
        continue;
      }

      next[r.checkType] = {
        status: r.logicalStatus,
        normalizedValue: this.normalizeObservedValue(
          r.checkType,
          r.observedValue,
        ),
      };
    }

    return next;
  }

  detectChanges(
    results: CheckerResult[],
    previous: MonitoredObservationSnapshot | null,
  ): DetectedMonitoringChange[] {
    if (!previous) {
      return [];
    }

    const changes: DetectedMonitoringChange[] = [];

    for (const r of results) {
      if (!MONITORED_CHECKS.has(r.checkType)) {
        continue;
      }
      // Do not treat transient DNS timeout / unassessed gap as a deleted DNS record
      if (r.logicalStatus === 'ERROR' || r.logicalStatus === 'NOT_ASSESSED') {
        continue;
      }

      const prev = previous[r.checkType];
      if (!prev) {
        continue;
      }

      const newNorm = this.normalizeObservedValue(r.checkType, r.observedValue);
      const statusChanged = prev.status !== r.logicalStatus;
      const valueChanged = prev.normalizedValue !== newNorm;

      if (!statusChanged && !valueChanged) {
        continue;
      }

      let kind: DetectedMonitoringChange['kind'] = 'MODIFIED';
      let classification: MonitoringFindingClassification = 'CONFIRMED_CHANGE';
      if (
        (prev.status === 'PASS' &&
          (r.logicalStatus === 'FAIL' || r.logicalStatus === 'WARNING')) ||
        (prev.status === 'WARNING' && r.logicalStatus === 'FAIL')
      ) {
        kind = 'DEGRADED';
        classification = 'SECURITY_DEGRADATION';
      } else if (
        (prev.status === 'FAIL' || prev.status === 'WARNING') &&
        r.logicalStatus === 'PASS'
      ) {
        kind = 'RECOVERED';
        classification = 'SECURITY_IMPROVEMENT';
      }

      changes.push({
        checkType: r.checkType,
        previousStatus: prev.status,
        newStatus: r.logicalStatus,
        previousValue: prev.normalizedValue,
        newValue: newNorm,
        kind,
        classification,
      });
    }

    return changes;
  }

  detectAvailabilityGaps(
    results: CheckerResult[],
  ): AvailabilityGapObservation[] {
    const gaps: AvailabilityGapObservation[] = [];
    for (const r of results) {
      if (!MONITORED_CHECKS.has(r.checkType)) {
        continue;
      }
      if (r.logicalStatus === 'ERROR') {
        gaps.push({
          checkType: r.checkType,
          status: 'ERROR',
          classification: 'TEMPORARY_LOOKUP_FAILURE',
          reason: r.errorReason ?? null,
        });
      } else if (r.logicalStatus === 'NOT_ASSESSED') {
        gaps.push({
          checkType: r.checkType,
          status: 'NOT_ASSESSED',
          classification: 'ASSESSMENT_UNAVAILABLE',
          reason: r.errorReason ?? null,
        });
      }
    }
    return gaps;
  }
}

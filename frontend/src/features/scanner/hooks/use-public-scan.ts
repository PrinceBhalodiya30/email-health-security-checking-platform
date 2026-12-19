'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import {
  fetchPublicScanReport,
  fetchPublicScanStatus,
  revokePublicScanAccess,
  submitAuthenticatedScan,
  submitPublicScan,
} from '@/features/scanner/api/public-scan.api';
import {
  removeScanToken,
  saveEnteredDomain,
  savePendingClaimScan,
  saveScanToken,
} from '@/lib/auth/scan-token-store';

export function useCreatePublicScanMutation() {
  return useMutation({
    mutationFn: submitPublicScan,
    onSuccess: (data) => {
      saveScanToken(data.scanId, data.accessToken);
      if (data.enteredDomain && data.enteredDomain !== data.domain) {
        saveEnteredDomain(data.scanId, data.enteredDomain);
      }
    },
  });
}

export function useCreateUserScanMutation(userId: string) {
  return useMutation({
    mutationFn: async (domain: string) => {
      const created = await submitAuthenticatedScan(domain);
      saveScanToken(created.scanId, created.accessToken);
      if (created.enteredDomain && created.enteredDomain !== created.domain) {
        saveEnteredDomain(created.scanId, created.enteredDomain);
      }
      if (userId) {
        savePendingClaimScan(created.scanId);
      }
      return created;
    },
  });
}

export function usePublicScanStatusQuery(
  scanId: string,
  scanToken: string | null,
) {
  return useQuery({
    queryKey: ['public-scan-status', scanId],
    queryFn: () => fetchPublicScanStatus(scanId, scanToken ?? ''),
    enabled: Boolean(scanId && scanToken),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status === 'RUNNING') {
        return 1_500;
      }
      if (status === 'QUEUED') {
        return 2_000;
      }
      return false;
    },
  });
}

export function usePublicScanReportQuery(
  scanId: string,
  scanToken: string | null,
) {
  return useQuery({
    queryKey: ['public-scan-report', scanId],
    queryFn: () => fetchPublicScanReport(scanId, scanToken ?? ''),
    enabled: Boolean(scanId && scanToken),
  });
}

export function useRevokePublicScanMutation(
  scanId: string,
  scanToken: string | null,
) {
  return useMutation({
    mutationFn: () => revokePublicScanAccess(scanId, scanToken ?? ''),
    onSuccess: () => {
      removeScanToken(scanId);
    },
  });
}

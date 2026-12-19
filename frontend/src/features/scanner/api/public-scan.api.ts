import { apiRequest } from '@/lib/api/client';
import {
  CreatePublicScanResponse,
  PublicScanReportResponse,
  PublicScanStatusResponse,
} from '@/types/public-scan';

export interface CreatePublicScanPayload {
  domain: string;
  captchaToken?: string;
}

export async function submitPublicScan(
  payload: CreatePublicScanPayload,
): Promise<CreatePublicScanResponse> {
  return apiRequest<CreatePublicScanResponse>('/public/scans', {
    method: 'POST',
    body: payload,
  });
}

/** Signed-in scan: per-user quota instead of anonymous CAPTCHA/IP limits. */
export async function submitAuthenticatedScan(
  domain: string,
): Promise<CreatePublicScanResponse> {
  return apiRequest<CreatePublicScanResponse>('/scans', {
    method: 'POST',
    body: { domain },
  });
}

export async function fetchPublicScanStatus(
  scanId: string,
  scanToken: string,
): Promise<PublicScanStatusResponse> {
  return apiRequest<PublicScanStatusResponse>(`/public/scans/${scanId}`, {
    method: 'GET',
    scanToken,
  });
}

export async function fetchPublicScanReport(
  scanId: string,
  scanToken: string,
): Promise<PublicScanReportResponse> {
  return apiRequest<PublicScanReportResponse>(
    `/public/scans/${scanId}/report`,
    {
      method: 'GET',
      scanToken,
    },
  );
}

export async function revokePublicScanAccess(
  scanId: string,
  scanToken: string,
): Promise<{ revoked: true }> {
  return apiRequest<{ revoked: true }>(`/public/scans/${scanId}/revoke`, {
    method: 'POST',
    scanToken,
  });
}

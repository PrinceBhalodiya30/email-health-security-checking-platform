import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';

export type MagicLinkPurpose = 'LOGIN';
export type PlatformRole = 'USER' | 'ADMIN';

export interface AuthenticatedContext {
  userId: string;
  email: string;
  platformRole: PlatformRole;
  sessionId: string;
}

export interface SessionCredentials {
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  expiresAt: Date;
}

const ACCESS_TOKEN_ISSUED_AT_LENGTH = 9;

export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function generateAccessToken(now = Date.now()): string {
  const issuedAt = Math.floor(now).toString(36);
  if (issuedAt.length > ACCESS_TOKEN_ISSUED_AT_LENGTH) {
    throw new RangeError('Access token timestamp is out of range.');
  }
  // Keep the 15-minute token lifetime independent of admin activity tracking.
  return `${issuedAt.padStart(ACCESS_TOKEN_ISSUED_AT_LENGTH, '0')}${generateOpaqueToken(32)}`;
}

export function getAccessTokenIssuedAt(rawToken: string): number | null {
  if (!isValidOpaqueTokenFormat(rawToken)) {
    return null;
  }

  const encoded = rawToken.slice(0, ACCESS_TOKEN_ISSUED_AT_LENGTH);
  if (!/^[0-9a-z]{9}$/.test(encoded)) {
    return null;
  }

  const issuedAt = Number.parseInt(encoded, 36);
  if (
    !Number.isSafeInteger(issuedAt) ||
    issuedAt <= 0 ||
    issuedAt.toString(36).padStart(ACCESS_TOKEN_ISSUED_AT_LENGTH, '0') !==
      encoded
  ) {
    return null;
  }

  return issuedAt;
}

export function generateNumericOtp(): string {
  return randomInt(100_000, 1_000_000).toString();
}

export function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function hashIp(ip: string, secret: string): string {
  return createHmac('sha256', secret).update(ip, 'utf8').digest('hex');
}

export function isValidOpaqueTokenFormat(token: string): boolean {
  return /^[A-Za-z0-9_-]{20,128}$/.test(token);
}

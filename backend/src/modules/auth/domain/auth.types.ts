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

export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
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

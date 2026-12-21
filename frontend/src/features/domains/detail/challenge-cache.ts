import type { ChallengeResponse } from "./types";

const KEY_PREFIX = "emailhealth:domain-verify-challenge:";

export function getChallengeCacheKey(userId: string, domainId: string): string {
  return `${KEY_PREFIX}${userId}:${domainId}`;
}

function isValidChallenge(value: unknown): value is ChallengeResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.txtName === "string" &&
    candidate.txtName.length > 0 &&
    typeof candidate.txtValue === "string" &&
    candidate.txtValue.length > 0 &&
    typeof candidate.expiresAt === "string" &&
    candidate.expiresAt.length > 0
  );
}

/** Reads a cached challenge for this tab if it is valid and not yet expired. */
export function readCachedChallenge(
  userId: string,
  domainId: string,
  nowMs: number = Date.now(),
): ChallengeResponse | null {
  if (typeof window === "undefined") return null;
  const key = getChallengeCacheKey(userId, domainId);
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isValidChallenge(parsed)) {
      window.sessionStorage.removeItem(key);
      return null;
    }
    const expiresMs = Date.parse(parsed.expiresAt);
    if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
      window.sessionStorage.removeItem(key);
      return null;
    }
    return {
      txtName: parsed.txtName,
      txtValue: parsed.txtValue,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // Ignore storage errors.
    }
    return null;
  }
}

export function writeCachedChallenge(
  userId: string,
  domainId: string,
  challenge: ChallengeResponse,
): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      getChallengeCacheKey(userId, domainId),
      JSON.stringify({
        txtName: challenge.txtName,
        txtValue: challenge.txtValue,
        expiresAt: challenge.expiresAt,
      }),
    );
  } catch {
    // Ignore storage quota/privacy mode errors; in-memory state still works.
  }
}

export function clearCachedChallenge(userId: string, domainId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(getChallengeCacheKey(userId, domainId));
  } catch {
    // Ignore storage errors.
  }
}

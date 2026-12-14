// Keys were renamed from "domainpulse:" to "sendora:". Writes use the new keys; reads fall
// back to the legacy keys so in-flight scan claims and invites survive the rename, and every
// removal clears both. Legacy keys are dropped as they are touched.
const STORAGE_PREFIX = 'sendora:scan-token:';
const ENTERED_DOMAIN_PREFIX = 'sendora:scan-entered-domain:';
const PENDING_CLAIM_KEY = 'sendora:pending-claim-scan';
const PENDING_INVITE_KEY = 'sendora:pending-invite';
const LEGACY_STORAGE_PREFIX = 'domainpulse:scan-token:';
const LEGACY_ENTERED_DOMAIN_PREFIX = 'domainpulse:scan-entered-domain:';
const LEGACY_PENDING_CLAIM_KEY = 'domainpulse:pending-claim-scan';
const LEGACY_PENDING_INVITE_KEY = 'domainpulse:pending-invite';

export function saveScanToken(scanId: string, token: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.setItem(`${STORAGE_PREFIX}${scanId}`, token);
}

export function getScanToken(scanId: string): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return (
    window.localStorage.getItem(`${STORAGE_PREFIX}${scanId}`) ??
    window.sessionStorage.getItem(`${STORAGE_PREFIX}${scanId}`) ??
    window.localStorage.getItem(`${LEGACY_STORAGE_PREFIX}${scanId}`) ??
    window.sessionStorage.getItem(`${LEGACY_STORAGE_PREFIX}${scanId}`)
  );
}

export function removeScanToken(scanId: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  for (const prefix of [STORAGE_PREFIX, LEGACY_STORAGE_PREFIX]) {
    window.localStorage.removeItem(`${prefix}${scanId}`);
    window.sessionStorage.removeItem(`${prefix}${scanId}`);
  }
  for (const prefix of [ENTERED_DOMAIN_PREFIX, LEGACY_ENTERED_DOMAIN_PREFIX]) {
    window.sessionStorage.removeItem(`${prefix}${scanId}`);
  }
}

/**
 * Remembers the exact name the visitor typed for a scan, so the report can say
 * "You entered X. We checked Y." when the scan ran against the registrable
 * domain. Kept in sessionStorage only: a shared or freshly opened report link
 * shows no note rather than guessing.
 */
export function saveEnteredDomain(scanId: string, enteredDomain: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.sessionStorage.setItem(
    `${ENTERED_DOMAIN_PREFIX}${scanId}`,
    enteredDomain,
  );
}

export function getEnteredDomain(scanId: string): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return (
    window.sessionStorage.getItem(`${ENTERED_DOMAIN_PREFIX}${scanId}`) ??
    window.sessionStorage.getItem(`${LEGACY_ENTERED_DOMAIN_PREFIX}${scanId}`)
  );
}

export function listStoredScanTokens(): Array<{ scanId: string; token: string }> {
  if (typeof window === 'undefined') {
    return [];
  }
  const items = new Map<string, string>();
  // Legacy first so a new-prefix entry for the same scan wins.
  for (const prefix of [LEGACY_STORAGE_PREFIX, STORAGE_PREFIX]) {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(prefix)) {
        continue;
      }
      const scanId = key.slice(prefix.length);
      const token = window.localStorage.getItem(key);
      if (scanId && token) {
        items.set(scanId, token);
      }
    }
  }
  return [...items].map(([scanId, token]) => ({ scanId, token }));
}

/** Removes every stored anonymous-scan capability token (used on sign-out). */
export function clearAllScanTokens(): void {
  if (typeof window === 'undefined') {
    return;
  }
  for (const storage of [window.localStorage, window.sessionStorage]) {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (
        key &&
        [
          STORAGE_PREFIX,
          ENTERED_DOMAIN_PREFIX,
          LEGACY_STORAGE_PREFIX,
          LEGACY_ENTERED_DOMAIN_PREFIX,
        ].some((prefix) => key.startsWith(prefix))
      ) {
        keys.push(key);
      }
    }
    keys.forEach((key) => storage.removeItem(key));
  }
}

export function savePendingClaimScan(scanId: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.setItem(PENDING_CLAIM_KEY, scanId);
}

export function getPendingClaimScan(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return (
    window.localStorage.getItem(PENDING_CLAIM_KEY) ??
    window.localStorage.getItem(LEGACY_PENDING_CLAIM_KEY)
  );
}

export function clearPendingClaimScan(): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.removeItem(PENDING_CLAIM_KEY);
  window.localStorage.removeItem(LEGACY_PENDING_CLAIM_KEY);
}

export function savePendingInvite(token: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.setItem(PENDING_INVITE_KEY, token);
}

export function getPendingInvite(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return (
    window.localStorage.getItem(PENDING_INVITE_KEY) ??
    window.localStorage.getItem(LEGACY_PENDING_INVITE_KEY)
  );
}

export function clearPendingInvite(): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.removeItem(PENDING_INVITE_KEY);
  window.localStorage.removeItem(LEGACY_PENDING_INVITE_KEY);
}

const STORAGE_PREFIX = 'domainpulse:scan-token:';
const ENTERED_DOMAIN_PREFIX = 'domainpulse:scan-entered-domain:';
const PENDING_CLAIM_KEY = 'domainpulse:pending-claim-scan';
const PENDING_INVITE_KEY = 'domainpulse:pending-invite';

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
    window.sessionStorage.getItem(`${STORAGE_PREFIX}${scanId}`)
  );
}

export function removeScanToken(scanId: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.removeItem(`${STORAGE_PREFIX}${scanId}`);
  window.sessionStorage.removeItem(`${STORAGE_PREFIX}${scanId}`);
  window.sessionStorage.removeItem(`${ENTERED_DOMAIN_PREFIX}${scanId}`);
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
  return window.sessionStorage.getItem(`${ENTERED_DOMAIN_PREFIX}${scanId}`);
}

export function listStoredScanTokens(): Array<{ scanId: string; token: string }> {
  if (typeof window === 'undefined') {
    return [];
  }
  const items: Array<{ scanId: string; token: string }> = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (!key || !key.startsWith(STORAGE_PREFIX)) {
      continue;
    }
    const scanId = key.slice(STORAGE_PREFIX.length);
    const token = window.localStorage.getItem(key);
    if (scanId && token) {
      items.push({ scanId, token });
    }
  }
  return items;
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
        (key.startsWith(STORAGE_PREFIX) || key.startsWith(ENTERED_DOMAIN_PREFIX))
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
  return window.localStorage.getItem(PENDING_CLAIM_KEY);
}

export function clearPendingClaimScan(): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.removeItem(PENDING_CLAIM_KEY);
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
  return window.localStorage.getItem(PENDING_INVITE_KEY);
}

export function clearPendingInvite(): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.localStorage.removeItem(PENDING_INVITE_KEY);
}

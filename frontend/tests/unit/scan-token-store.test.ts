import {
  clearAllScanTokens,
  clearPendingClaimScan,
  getPendingClaimScan,
  getScanToken,
  listStoredScanTokens,
  removeScanToken,
  saveScanToken,
} from '@/lib/auth/scan-token-store';

describe('scan-token-store key rename', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('writes the new sendora: key', () => {
    saveScanToken('s1', 'tok');
    expect(window.localStorage.getItem('sendora:scan-token:s1')).toBe('tok');
    expect(window.localStorage.getItem('domainpulse:scan-token:s1')).toBeNull();
  });

  it('still reads a token and pending claim saved under the legacy key', () => {
    window.localStorage.setItem('domainpulse:scan-token:s2', 'old');
    window.localStorage.setItem('domainpulse:pending-claim-scan', 's2');
    expect(getScanToken('s2')).toBe('old');
    expect(getPendingClaimScan()).toBe('s2');
    expect(listStoredScanTokens()).toEqual([{ scanId: 's2', token: 'old' }]);
  });

  it('prefers the new key and lists each scan once', () => {
    window.localStorage.setItem('domainpulse:scan-token:s3', 'old');
    saveScanToken('s3', 'new');
    expect(getScanToken('s3')).toBe('new');
    expect(listStoredScanTokens()).toEqual([{ scanId: 's3', token: 'new' }]);
  });

  it('removal and sign-out clear both generations', () => {
    window.localStorage.setItem('domainpulse:scan-token:a', '1');
    saveScanToken('b', '2');
    window.localStorage.setItem('domainpulse:pending-claim-scan', 'a');
    removeScanToken('a');
    expect(getScanToken('a')).toBeNull();
    clearPendingClaimScan();
    expect(getPendingClaimScan()).toBeNull();
    clearAllScanTokens();
    expect(getScanToken('b')).toBeNull();
  });
});

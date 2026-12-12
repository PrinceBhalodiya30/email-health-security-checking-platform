import { randomBytes } from 'node:crypto';
import { openSecret, sealSecret } from './secret-box';

describe('secret-box', () => {
  const key = randomBytes(32);
  it('round-trips and does not store plaintext', () => {
    const sealed = sealSecret('cf-token-abcdef', key);
    expect(JSON.stringify(sealed)).not.toContain('cf-token');
    expect(openSecret(sealed, key)).toBe('cf-token-abcdef');
  });
  it('rejects the wrong key and tampered data', () => {
    const sealed = sealSecret('secret', key);
    expect(() => openSecret(sealed, randomBytes(32))).toThrow();
    expect(() =>
      openSecret(
        { ...sealed, ciphertext: sealSecret('x', key).ciphertext },
        key,
      ),
    ).toThrow();
  });
  it('requires a 32 byte key', () => {
    expect(() => sealSecret('a', randomBytes(16))).toThrow();
  });
});

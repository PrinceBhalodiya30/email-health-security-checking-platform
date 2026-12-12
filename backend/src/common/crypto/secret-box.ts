import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface SealedSecret {
  ciphertext: string;
  iv: string;
  tag: string;
}

/** AES-256-GCM. `key` must be exactly 32 bytes. */
export function sealSecret(plaintext: string, key: Buffer): SealedSecret {
  if (key.length !== 32) throw new Error('Secret key must be 32 bytes.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  return {
    ciphertext: ciphertext.toString('base64url'),
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
  };
}

/** Throws when the key is wrong or the data was tampered with. */
export function openSecret(sealed: SealedSecret, key: Buffer): string {
  if (key.length !== 32) throw new Error('Secret key must be 32 bytes.');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(sealed.iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(sealed.ciphertext, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

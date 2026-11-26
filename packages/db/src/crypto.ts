import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/** AES-256-GCM encryption for third-party secrets (credentials table). */
export function encryptSecret(plain: string, masterKeyB64: string, keyId: string) {
  const key = Buffer.from(masterKeyB64, 'base64');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    keyId,
    last4: plain.slice(-4),
  };
}

export function decryptSecret(row: { ciphertext: string; iv: string; authTag: string }, masterKeyB64: string): string {
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(masterKeyB64, 'base64'), Buffer.from(row.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(row.authTag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(row.ciphertext, 'base64')), decipher.final()]).toString('utf8');
}

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

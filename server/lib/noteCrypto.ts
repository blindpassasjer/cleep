// Per-note password locking. A note's key is derived from its password via scrypt and never
// stored -- the server persists only a salt, a verifier (so a wrong password can be rejected
// without attempting a real decrypt), and the AES-256-GCM parameters for whatever's encrypted
// under that key. Losing the password means losing the note: there is no recovery path by design.
import { createCipheriv, createDecipheriv, createHmac, pbkdf2, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;
const pbkdf2Async = promisify(pbkdf2);

const KEY_LEN = 32; // AES-256
const IV_LEN = 12; // GCM standard nonce size
const SALT_LEN = 16;
const VERIFIER_INFO = 'cleep-note-lock-v1';

export interface EncryptedPayload {
  ciphertext: string; // base64
  iv: string; // base64
  authTag: string; // base64
}

export function generateSalt(): Buffer {
  return randomBytes(SALT_LEN);
}

/** scrypt is deliberately slow (well over 100ms at this cost factor) -- fine for an interactive
 *  "unlock this note" action, but callers must never run it on a bulk-read path like GET /notes. */
export async function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return scryptAsync(password, salt, KEY_LEN);
}

// A note's stored `lockSalt` also says how its key was derived:
//   "<base64 salt>"                        scrypt (the Docker default, and every note locked before this)
//   "pbkdf2-sha256$<iterations>$<base64>"  PBKDF2, used when PASSWORD_HASH=pbkdf2 (Cloudflare), since
//                                          scrypt costs ~40ms of CPU there against a 10ms budget.
// Unlocking always follows what the note says, so a database moved between the two keeps working.
const PBKDF2_PREFIX = 'pbkdf2-sha256$';
const DEFAULT_LOCK_PBKDF2_ITERATIONS = 50_000;

function lockPbkdf2Iterations(): number {
  const raw = Number(process.env.PASSWORD_HASH_ITERATIONS);
  return Number.isInteger(raw) && raw >= 10_000 && raw <= 100_000 ? raw : DEFAULT_LOCK_PBKDF2_ITERATIONS;
}

/** A fresh `lockSalt` value for a note being locked now, in this deployment's scheme. */
export function newLockSalt(): string {
  const salt = generateSalt().toString('base64');
  return process.env.PASSWORD_HASH === 'pbkdf2' ? `${PBKDF2_PREFIX}${lockPbkdf2Iterations()}$${salt}` : salt;
}

/** Derives a note's key from its password and stored `lockSalt` (either format above). */
export async function deriveLockKey(password: string, storedSalt: string): Promise<Buffer> {
  if (storedSalt.startsWith(PBKDF2_PREFIX)) {
    const [iterations, salt] = storedSalt.slice(PBKDF2_PREFIX.length).split('$');
    return pbkdf2Async(password, Buffer.from(salt, 'base64'), Number(iterations), KEY_LEN, 'sha256');
  }
  return deriveKey(password, Buffer.from(storedSalt, 'base64'));
}

/** A password-check value derived from the key, so the server can reject a wrong password with a
 *  cheap comparison instead of needing to attempt a real AES-GCM decrypt every time. */
export function computeVerifier(key: Buffer): Buffer {
  return createHmac('sha256', key).update(VERIFIER_INFO).digest();
}

export function verifyKey(key: Buffer, expectedVerifier: Buffer): boolean {
  const actual = computeVerifier(key);
  return actual.length === expectedVerifier.length && timingSafeEqual(actual, expectedVerifier);
}

export function encryptBuffer(key: Buffer, plaintext: Buffer): { iv: Buffer; ciphertext: Buffer; authTag: Buffer } {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, ciphertext, authTag: cipher.getAuthTag() };
}

/** Throws if the key or any of iv/ciphertext/authTag was tampered with or doesn't match --
 *  callers should treat that as a wrong password rather than a generic 500. */
export function decryptBuffer(key: Buffer, iv: Buffer, ciphertext: Buffer, authTag: Buffer): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function encryptString(key: Buffer, plaintext: string): EncryptedPayload {
  const { iv, ciphertext, authTag } = encryptBuffer(key, Buffer.from(plaintext, 'utf8'));
  return { ciphertext: ciphertext.toString('base64'), iv: iv.toString('base64'), authTag: authTag.toString('base64') };
}

export function decryptString(key: Buffer, payload: EncryptedPayload): string {
  return decryptBuffer(
    key,
    Buffer.from(payload.iv, 'base64'),
    Buffer.from(payload.ciphertext, 'base64'),
    Buffer.from(payload.authTag, 'base64'),
  ).toString('utf8');
}

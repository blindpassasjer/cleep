import bcrypt from 'bcrypt';

// Password hashing with two schemes, picked per deployment by PASSWORD_HASH:
//
//   bcrypt  (default; Docker/Node) -- cost 12, ~250ms of CPU per hash.
//   pbkdf2  (Cloudflare Workers)   -- PBKDF2-SHA256 via WebCrypto. The Workers free plan allows
//           10ms of CPU per request, which bcrypt can't come close to; 50k iterations measured at
//           ~8ms. Tunable with PASSWORD_HASH_ITERATIONS.
//
// Stored hashes say which scheme made them, so a deployment can verify both (bcrypt only where the
// native module exists -- not on a Worker), and a login re-hashes a password stored under a weaker
// or different scheme (see needsRehash).

const BCRYPT_ROUNDS = 12;
const PBKDF2_PREFIX = '$pbkdf2-sha256$';
const DEFAULT_PBKDF2_ITERATIONS = 50_000;
// WebCrypto in Workers rejects more than 100k PBKDF2 iterations.
const MAX_PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;
const BCRYPT_PATTERN = /^\$2[aby]\$/;

type Scheme = 'bcrypt' | 'pbkdf2';

function configuredScheme(): Scheme {
  return process.env.PASSWORD_HASH === 'pbkdf2' ? 'pbkdf2' : 'bcrypt';
}

function configuredIterations(): number {
  const raw = Number(process.env.PASSWORD_HASH_ITERATIONS);
  if (Number.isInteger(raw) && raw >= 10_000) return Math.min(raw, MAX_PBKDF2_ITERATIONS);
  return DEFAULT_PBKDF2_ITERATIONS;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, HASH_BITS);
  return new Uint8Array(bits);
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function parsePbkdf2(stored: string): { iterations: number; salt: Uint8Array; hash: Uint8Array } | null {
  // $pbkdf2-sha256$i=50000$<salt b64>$<hash b64>
  const parts = stored.slice(PBKDF2_PREFIX.length).split('$');
  if (parts.length !== 3 || !parts[0].startsWith('i=')) return null;
  const iterations = Number(parts[0].slice(2));
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_PBKDF2_ITERATIONS) return null;
  try {
    return { iterations, salt: fromBase64(parts[1]), hash: fromBase64(parts[2]) };
  } catch {
    return null;
  }
}

export async function hashPassword(password: string): Promise<string> {
  if (configuredScheme() === 'bcrypt') return bcrypt.hash(password, BCRYPT_ROUNDS);
  const iterations = configuredIterations();
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await pbkdf2(password, salt, iterations);
  return `${PBKDF2_PREFIX}i=${iterations}$${toBase64(salt)}$${toBase64(hash)}`;
}

/**
 * Thrown when a stored hash can't be checked on this deployment -- a bcrypt hash (migrated from a
 * Docker install) on a Worker, where the native bcrypt module doesn't exist. Callers turn this into
 * "ask an admin to reset your password" rather than a plain wrong-password error.
 */
export class UnsupportedHashError extends Error {}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (stored.startsWith(PBKDF2_PREFIX)) {
    const parsed = parsePbkdf2(stored);
    if (!parsed) return false;
    return constantTimeEqual(await pbkdf2(password, parsed.salt, parsed.iterations), parsed.hash);
  }
  if (BCRYPT_PATTERN.test(stored)) {
    if (typeof bcrypt.compare !== 'function') {
      throw new UnsupportedHashError('bcrypt hashes cannot be verified on this deployment.');
    }
    return bcrypt.compare(password, stored);
  }
  return false;
}

/** True when a successful login should replace the stored hash with one in the configured scheme. */
export function needsRehash(stored: string): boolean {
  if (configuredScheme() === 'bcrypt') return !BCRYPT_PATTERN.test(stored);
  const parsed = stored.startsWith(PBKDF2_PREFIX) ? parsePbkdf2(stored) : null;
  return !parsed || parsed.iterations < configuredIterations();
}

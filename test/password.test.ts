import { describe, it, expect, afterEach } from 'vitest';
import bcrypt from 'bcrypt';
import { eq } from 'drizzle-orm';
import { hashPassword, needsRehash, verifyPassword } from '../server/lib/password.js';
import { createUser, login } from './helpers.js';
import { db } from '../server/db/client.js';
import { users } from '../server/db/tables.js';

const ENV_KEYS = ['PASSWORD_HASH', 'PASSWORD_HASH_ITERATIONS'] as const;
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('password hashing', () => {
  it('uses bcrypt by default', async () => {
    const hash = await hashPassword('correct horse');
    expect(hash).toMatch(/^\$2[aby]\$12\$/);
    expect(await verifyPassword('correct horse', hash)).toBe(true);
    expect(await verifyPassword('wrong', hash)).toBe(false);
  });

  it('uses PBKDF2 when PASSWORD_HASH=pbkdf2, with the configured iterations', async () => {
    process.env.PASSWORD_HASH = 'pbkdf2';
    process.env.PASSWORD_HASH_ITERATIONS = '20000';
    const hash = await hashPassword('correct horse');
    expect(hash).toMatch(/^\$pbkdf2-sha256\$i=20000\$[^$]+\$[^$]+$/);
    expect(await verifyPassword('correct horse', hash)).toBe(true);
    expect(await verifyPassword('correct horsE', hash)).toBe(false);
    expect(needsRehash(hash)).toBe(false);

    process.env.PASSWORD_HASH_ITERATIONS = '50000';
    expect(needsRehash(hash)).toBe(true);
  });

  it('rejects malformed hashes instead of throwing', async () => {
    expect(await verifyPassword('x', '$pbkdf2-sha256$i=abc$$')).toBe(false);
    expect(await verifyPassword('x', 'plaintext')).toBe(false);
  });

  it('re-hashes a bcrypt password into PBKDF2 on login once the deployment switches', async () => {
    const user = await createUser({ password: 'password123' });
    process.env.PASSWORD_HASH = 'pbkdf2';
    process.env.PASSWORD_HASH_ITERATIONS = '10000';

    await login(user);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row.passwordHash.startsWith('$pbkdf2-sha256$')).toBe(true);
    // And the new hash still logs in.
    await login(user);
    expect(await bcrypt.compare('password123', row.passwordHash).catch(() => false)).toBe(false);
  });
});

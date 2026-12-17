import { Router } from 'express';
import { hashPassword, needsRehash, UnsupportedHashError, verifyPassword } from '../lib/password.js';
import { isUniqueViolation } from '../db/errors.js';
import { and, eq, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users, sessions } from '../db/tables.js';
import {
  generateSessionToken,
  sessionExpiry,
  setSessionCookie,
  clearSessionCookie,
  getSessionToken,
  requireAuth,
} from '../middleware/session.js';
import { toPublicUser } from '../lib/user.js';
import { getRegistrationOpen } from '../lib/settings.js';


export const authRouter = Router();

authRouter.get('/registration-status', async (_req, res) => {
  try {
    res.json({ open: await getRegistrationOpen() });
  } catch (err) {
    console.error('Registration status lookup failed:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

authRouter.post('/register', async (req, res) => {
  try {
    if (!(await getRegistrationOpen())) {
      res.status(403).json({ user: null, error: 'Registration is currently closed.' });
      return;
    }

    const { email, username, password } = req.body ?? {};

    if (typeof email !== 'string' || !email.includes('@')) {
      res.json({ user: null, error: 'A valid email is required.' });
      return;
    }
    if (typeof username !== 'string' || username.trim().length < 2) {
      res.json({ user: null, error: 'Username must be at least 2 characters.' });
      return;
    }
    if (typeof password !== 'string' || password.length < 8) {
      res.json({ user: null, error: 'Password must be at least 8 characters.' });
      return;
    }

    const passwordHash = await hashPassword(password);
    const emailLower = email.trim().toLowerCase();
    const [row] = await db
      .insert(users)
      .values({
        id: crypto.randomUUID(),
        email: email.trim(),
        emailLower,
        username: username.trim(),
        passwordHash,
        role: 'user',
      })
      .returning();

    const token = generateSessionToken();
    const expiresAt = sessionExpiry();
    await db.insert(sessions).values({ token, userId: row.id, expiresAt });
    setSessionCookie(res, token, expiresAt, true);

    res.status(201).json({ user: toPublicUser(row), error: null });
  } catch (err) {
    if (isUniqueViolation(err)) {
      res.json({ user: null, error: 'An account with this email already exists.' });
      return;
    }
    console.error('Registration failed:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

authRouter.post('/login', async (req, res) => {
  try {
    const { email, password, rememberMe } = req.body ?? {};

    if (typeof email !== 'string' || typeof password !== 'string') {
      res.json({ user: null, error: 'Email and password are required.' });
      return;
    }

    const emailLower = email.trim().toLowerCase();
    const rows = await db.select().from(users).where(eq(users.emailLower, emailLower)).limit(1);
    const row = rows[0];

    if (!row) {
      res.json({ user: null, error: 'Invalid email or password.' });
      return;
    }

    let valid: boolean;
    try {
      valid = await verifyPassword(password, row.passwordHash);
    } catch (err) {
      if (!(err instanceof UnsupportedHashError)) throw err;
      res.json({ user: null, error: 'This account needs a password reset. Ask an admin to set a new password for you.' });
      return;
    }
    if (!valid) {
      res.json({ user: null, error: 'Invalid email or password.' });
      return;
    }
    if (needsRehash(row.passwordHash)) {
      await db.update(users).set({ passwordHash: await hashPassword(password) }).where(eq(users.id, row.id));
    }

    const token = generateSessionToken();
    const expiresAt = sessionExpiry();
    await db.insert(sessions).values({ token, userId: row.id, expiresAt });
    setSessionCookie(res, token, expiresAt, rememberMe !== false);

    res.json({ user: toPublicUser(row), error: null });
  } catch (err) {
    console.error('Login failed:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

authRouter.post('/logout', async (req, res) => {
  try {
    const token = getSessionToken(req);
    if (token) {
      await db.delete(sessions).where(eq(sessions.token, token));
    }
    clearSessionCookie(res);
    res.json({});
  } catch (err) {
    console.error('Logout failed:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

authRouter.get('/me', async (req, res) => {
  try {
    if (!req.userId) {
      res.json({ user: null });
      return;
    }
    const rows = await db.select().from(users).where(eq(users.id, req.userId)).limit(1);
    const row = rows[0];
    res.json({ user: row ? toPublicUser(row) : null });
  } catch (err) {
    console.error('Me lookup failed:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

authRouter.patch('/me', requireAuth, async (req, res) => {
  try {
    const { email, username } = (req.body ?? {}) as Record<string, unknown>;
    const updates: Partial<typeof users.$inferInsert> = {};

    if (email !== undefined) {
      if (typeof email !== 'string' || !email.includes('@')) {
        res.json({ user: null, error: 'A valid email is required.' });
        return;
      }
      updates.email = email.trim();
      updates.emailLower = email.trim().toLowerCase();
    }

    if (username !== undefined) {
      if (typeof username !== 'string' || username.trim().length < 2) {
        res.json({ user: null, error: 'Username must be at least 2 characters.' });
        return;
      }
      updates.username = username.trim();
    }

    if (Object.keys(updates).length === 0) {
      res.json({ user: null, error: 'No changes provided.' });
      return;
    }

    const [row] = await db.update(users).set(updates).where(eq(users.id, req.userId!)).returning();
    res.json({ user: row ? toPublicUser(row) : null, error: null });
  } catch (err) {
    if (isUniqueViolation(err)) {
      res.json({ user: null, error: 'An account with this email or username already exists.' });
      return;
    }
    console.error('Profile update failed:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

authRouter.post('/password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = (req.body ?? {}) as Record<string, unknown>;

    if (typeof currentPassword !== 'string' || !currentPassword) {
      res.json({ error: 'Current password is required.' });
      return;
    }
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      res.json({ error: 'Password must be at least 8 characters.' });
      return;
    }

    const rows = await db.select().from(users).where(eq(users.id, req.userId!)).limit(1);
    const row = rows[0];
    if (!row) {
      res.json({ error: 'Account not found.' });
      return;
    }

    const valid = await verifyPassword(currentPassword, row.passwordHash).catch((err) => {
      if (err instanceof UnsupportedHashError) return false;
      throw err;
    });
    if (!valid) {
      res.json({ error: 'Current password is incorrect.' });
      return;
    }

    const passwordHash = await hashPassword(newPassword);
    await db.update(users).set({ passwordHash }).where(eq(users.id, req.userId!));

    // Revoke every other session for this account -- a stolen/leaked cookie shouldn't survive a
    // password change. The session making this request is kept alive so the user isn't logged out
    // of the device they just used to change it.
    const currentToken = getSessionToken(req);
    await db
      .delete(sessions)
      .where(currentToken ? and(eq(sessions.userId, req.userId!), ne(sessions.token, currentToken)) : eq(sessions.userId, req.userId!));

    res.json({ error: null });
  } catch (err) {
    console.error('Password update failed:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

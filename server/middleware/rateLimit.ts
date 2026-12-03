import type { Request, Response, NextFunction } from 'express';

export interface RateLimitOptions {
  /** Rolling window length in milliseconds. */
  windowMs: number;
  /** Max requests permitted per client (keyed by req.ip) within a window. */
  max: number;
}

const DEFAULT_AUTH_WINDOW_MS = 60_000;
const DEFAULT_AUTH_MAX = 20;
const DEFAULT_UPLOAD_MAX = 60;

function readIntEnv(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isInteger(raw) && raw > 0 ? raw : fallback;
}

/**
 * Decides whether one more request from `key` fits the limiter called `name`. Node uses the
 * in-memory backend below; the Cloudflare Worker installs one backed by its Rate Limiting bindings,
 * since separate Worker isolates share no memory.
 */
export interface RateLimitBackend {
  hit(name: string, key: string, options: RateLimitOptions): boolean | Promise<boolean>;
}

/**
 * Simple in-memory fixed-window limiter. Fine for a single-instance self-hosted deployment.
 * Expired entries are swept lazily on every call so the maps can't grow without bound from
 * one-off IPs.
 */
export function createMemoryRateLimitBackend(): RateLimitBackend {
  const buckets = new Map<string, Map<string, { count: number; resetAt: number }>>();
  return {
    hit(name, key, { windowMs, max }) {
      const now = Date.now();
      let hits = buckets.get(name);
      if (!hits) {
        hits = new Map();
        buckets.set(name, hits);
      }
      for (const [k, v] of hits) {
        if (v.resetAt < now) hits.delete(k);
      }
      const entry = hits.get(key);
      if (!entry || entry.resetAt < now) {
        hits.set(key, { count: 1, resetAt: now + windowMs });
        return true;
      }
      if (entry.count >= max) return false;
      entry.count += 1;
      return true;
    },
  };
}

let backend: RateLimitBackend = createMemoryRateLimitBackend();

export function setRateLimitBackend(next: RateLimitBackend): void {
  backend = next;
}

/**
 * The client's IP. Behind Cloudflare, CLIENT_IP_HEADER=cf-connecting-ip names the header that
 * carries it; otherwise Express's req.ip (which honours TRUST_PROXY).
 */
export function clientIp(req: Request): string {
  const header = process.env.CLIENT_IP_HEADER;
  if (header) {
    const value = req.header(header);
    if (value) return value.split(',')[0].trim();
  }
  return req.ip ?? 'unknown';
}

let limiterSeq = 0;

export function createRateLimit(options: RateLimitOptions & { name?: string }) {
  const name = options.name ?? `limiter-${++limiterSeq}`;

  /** True if one more request from `key` is allowed. Fails open: a limiter outage shouldn't take the app down. */
  async function check(key: string): Promise<boolean> {
    try {
      return await backend.hit(name, key, options);
    } catch (err) {
      console.error('Rate limit check failed:', err);
      return true;
    }
  }

  const middleware = async function rateLimit(req: Request, res: Response, next: NextFunction): Promise<void> {
    if (!(await check(clientIp(req)))) {
      res.status(429).json({ error: TOO_MANY_REQUESTS });
      return;
    }
    next();
  };
  // The Cloudflare Worker's own upload handler (outside Express) checks the same limiter directly.
  return Object.assign(middleware, { check });
}

export const TOO_MANY_REQUESTS = 'Too many requests. Please try again shortly.';

/**
 * Limiter for auth endpoints (login/register/password). Tunable via AUTH_RATE_LIMIT_MAX and
 * AUTH_RATE_LIMIT_WINDOW_MS; defaults preserve the historical 20 requests / 60s.
 */
export const authRateLimit = createRateLimit({
  name: 'auth',
  windowMs: readIntEnv('AUTH_RATE_LIMIT_WINDOW_MS', DEFAULT_AUTH_WINDOW_MS),
  max: readIntEnv('AUTH_RATE_LIMIT_MAX', DEFAULT_AUTH_MAX),
});

/**
 * Limiter for write-heavy endpoints (attachment uploads, data export/import). Tunable via
 * UPLOAD_RATE_LIMIT_MAX / UPLOAD_RATE_LIMIT_WINDOW_MS.
 */
export const uploadRateLimit = createRateLimit({
  name: 'upload',
  windowMs: readIntEnv('UPLOAD_RATE_LIMIT_WINDOW_MS', DEFAULT_AUTH_WINDOW_MS),
  max: readIntEnv('UPLOAD_RATE_LIMIT_MAX', DEFAULT_UPLOAD_MAX),
});

/**
 * Limiter for note-lock/unlock attempts -- effectively a password-guessing surface, same concern
 * as authRateLimit on /api/auth. Tunable via NOTE_LOCK_RATE_LIMIT_MAX / _WINDOW_MS.
 */
export const noteLockRateLimit = createRateLimit({
  name: 'noteLock',
  windowMs: readIntEnv('NOTE_LOCK_RATE_LIMIT_WINDOW_MS', DEFAULT_AUTH_WINDOW_MS),
  max: readIntEnv('NOTE_LOCK_RATE_LIMIT_MAX', DEFAULT_AUTH_MAX),
});

/**
 * Limiter for the link-preview endpoints. Opening a view full of linked notes fans out into one
 * metadata request plus an image/favicon proxy request per card, so this ceiling is higher than
 * the upload one. Tunable via LINK_PREVIEW_RATE_LIMIT_MAX / LINK_PREVIEW_RATE_LIMIT_WINDOW_MS.
 */
export const linkPreviewRateLimit = createRateLimit({
  name: 'linkPreview',
  windowMs: readIntEnv('LINK_PREVIEW_RATE_LIMIT_WINDOW_MS', DEFAULT_AUTH_WINDOW_MS),
  max: readIntEnv('LINK_PREVIEW_RATE_LIMIT_MAX', 300),
});

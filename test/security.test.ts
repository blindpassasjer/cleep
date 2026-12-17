import { describe, it, expect, afterEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';

describe('security headers', () => {
  const original = process.env.COOKIE_SECURE;
  afterEach(() => {
    process.env.COOKIE_SECURE = original;
  });

  it('sets the baseline headers on every response', async () => {
    const res = await request(createApp()).get('/api/auth/registration-status');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['permissions-policy']).toContain('microphone=(self)');
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
  });

  it('emits HSTS only when COOKIE_SECURE is enabled', async () => {
    process.env.COOKIE_SECURE = 'false';
    const insecure = await request(createApp()).get('/api/auth/registration-status');
    expect(insecure.headers['strict-transport-security']).toBeUndefined();

    process.env.COOKIE_SECURE = 'true';
    const secure = await request(createApp()).get('/api/auth/registration-status');
    expect(secure.headers['strict-transport-security']).toContain('max-age=');
  });
});

describe('static asset headers on Cloudflare (public/_headers)', () => {
  it('match the headers the server sends', async () => {
    const { readFileSync } = await import('node:fs');
    const { securityHeaderList } = await import('../server/middleware/securityHeaders.js');
    const text = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
    const block = text.split(/^\/\*$/m)[1].split(/\n\s*\n/)[0];
    const fromFile = block
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]);

    process.env.COOKIE_SECURE = 'true'; // Workers are always served over HTTPS
    expect(fromFile).toEqual(securityHeaderList());
  });
});

import { createMemoryRateLimitBackend, type RateLimitBackend } from '../middleware/rateLimit.js';

/** A Workers Rate Limiting binding (`ratelimits` in wrangler.jsonc). */
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * Rate limiting across Worker isolates: each named limiter maps to a binding whose limit and period
 * are set in wrangler.jsonc (the binding API only allows 10s or 60s periods). Counters are per
 * Cloudflare location and eventually consistent, which is fine for slowing down password guessing.
 * A limiter with no binding falls back to per-isolate memory rather than not limiting at all.
 */
export function createBindingRateLimitBackend(bindings: Record<string, RateLimitBinding | undefined>): RateLimitBackend {
  const memory = createMemoryRateLimitBackend();
  return {
    async hit(name, key, options) {
      const binding = bindings[name];
      if (!binding) return memory.hit(name, key, options);
      const { success } = await binding.limit({ key: `${name}:${key}` });
      return success;
    },
  };
}

import { assertPublicUrl, type SafeTarget } from './ssrf.js';
import { httpGet, type HttpGetResult } from './httpGet.js';

/**
 * How link previews reach other sites. Node validates and resolves the URL itself, then connects
 * to the pinned address with node:http(s) (see ssrf.ts and httpGet.ts); the Cloudflare Worker
 * swaps in a fetch()-based version (server/cloudflare/outbound.ts).
 */
export interface Outbound {
  resolve(rawUrl: string): Promise<SafeTarget>;
  get(url: URL, pinnedAddress: string, signal: AbortSignal): Promise<HttpGetResult>;
}

// Looked up on every call (not captured) so tests can mock the httpGet module.
let impl: Outbound | null = null;

export function setOutbound(next: Outbound): void {
  impl = next;
}

export const outbound: Outbound = {
  resolve: (rawUrl) => (impl ? impl.resolve(rawUrl) : assertPublicUrl(rawUrl)),
  get: (url, pinnedAddress, signal) => (impl ? impl.get(url, pinnedAddress, signal) : httpGet(url, pinnedAddress, signal)),
};

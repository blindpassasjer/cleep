import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { checkUrlShape } from '../lib/ssrf.js';
import { USER_AGENT } from '../lib/httpGet.js';
import type { Outbound } from '../lib/outbound.js';

/**
 * Link-preview fetching on Workers. There's no DNS pinning to do: a Worker's fetch() resolves the
 * name itself and has no route into a private network, so the URL-shape checks are what's left.
 * fetch() also decompresses gzip/brotli on its own. Redirects stay manual so every hop is checked.
 */
export const workerOutbound: Outbound = {
  async resolve(rawUrl) {
    const { url } = checkUrlShape(rawUrl);
    return { url, address: '' };
  },

  async get(url, _pinnedAddress, signal) {
    const res = await fetch(url, {
      redirect: 'manual',
      signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    const len = res.headers.get('content-length');
    return {
      status: res.status,
      location: res.headers.get('location'),
      contentType: res.headers.get('content-type') ?? '',
      contentLength: len !== null && /^\d+$/.test(len) ? Number(len) : null,
      body: res.body ? Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>) : Readable.from([]),
    };
  },
};

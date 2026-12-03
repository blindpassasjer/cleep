import { afterEach, describe, expect, it, vi } from 'vitest';
import { workerOutbound } from '../../server/cloudflare/outbound.js';
import { SsrfError } from '../../server/lib/ssrf.js';

afterEach(() => vi.unstubAllGlobals());

describe('link-preview fetching on Workers', () => {
  it('rejects private literals, localhost and odd ports without fetching', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    for (const url of ['http://127.0.0.1/', 'http://[::1]/', 'http://10.0.0.5/', 'http://localhost/', 'http://app.localhost/', 'https://example.com:8443/', 'ftp://example.com/']) {
      await expect(workerOutbound.resolve(url)).rejects.toBeInstanceOf(SsrfError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(workerOutbound.resolve('https://example.com/a')).resolves.toMatchObject({ address: '' });
  });

  it('fetches without following redirects and exposes the body as a Node stream', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('<html><title>Hi</title></html>', { status: 200, headers: { 'content-type': 'text/html', 'content-length': '31' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const res = await workerOutbound.get(new URL('https://example.com/'), '', new AbortController().signal);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
    expect(res).toMatchObject({ status: 200, contentType: 'text/html', contentLength: 31, location: null });
    let text = '';
    for await (const chunk of res.body) text += chunk.toString();
    expect(text).toContain('<title>Hi</title>');
  });
});

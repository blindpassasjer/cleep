import cookieParser from 'cookie-parser';
import { SESSION_COOKIE, userIdForSessionToken } from '../middleware/session.js';
import { TOO_MANY_REQUESTS, uploadRateLimit } from '../middleware/rateLimit.js';
import { securityHeaderList } from '../middleware/securityHeaders.js';
import { attachmentToApi, checkRawUpload } from '../lib/attachments.js';
import { attachmentFileHeaders, insertAttachment, newAttachmentKey, servableAttachment, uploadRefusal } from '../lib/attachmentAccess.js';
import { parseRangeHeader } from '../lib/range.js';
import type { R2BucketLike } from './r2Storage.js';

// Attachment upload and download on Workers, answered here instead of through Express. Express
// would turn the body into a Node stream and run JavaScript for every chunk; a 100MB video would
// blow the 10ms CPU budget. Here the bytes go request body -> R2 (and R2 -> response) as native
// streams, and JavaScript only does the checks. The rules are the same functions the Express
// routes use (server/lib/attachmentAccess.ts).

const UPLOAD_PATH = /^\/api\/notes\/([^/]+)\/attachments\/?$/;
const DOWNLOAD_PATH = /^\/api\/attachments\/([^/]+)\/file$/;

function json(status: number, body: unknown, extra: [string, string][] = []): Response {
  const headers = new Headers([...securityHeaderList(), ['Content-Type', 'application/json; charset=utf-8'], ...extra]);
  return new Response(JSON.stringify(body), { status, headers });
}

function cookieValue(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** The signed-in user, verified exactly as cookie-parser + attachSession do for Express. */
async function sessionUserId(request: Request): Promise<string | null> {
  const raw = cookieValue(request, SESSION_COOKIE);
  const secret = process.env.SESSION_SECRET;
  if (!raw || !raw.startsWith('s:') || !secret) return null;
  const token = cookieParser.signedCookie(raw, secret);
  return typeof token === 'string' && token ? userIdForSessionToken(token) : null;
}

/** Answers the request if it's an attachment upload or download; otherwise returns null. */
export async function handleAttachmentRequest(request: Request, bucket: R2BucketLike): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const upload = request.method === 'POST' ? UPLOAD_PATH.exec(pathname) : null;
  const download = request.method === 'GET' || request.method === 'HEAD' ? DOWNLOAD_PATH.exec(pathname) : null;
  if (!upload && !download) return null;

  const userId = await sessionUserId(request);
  if (!userId) return json(401, { error: 'Authentication required.' });

  return upload ? handleUpload(request, bucket, userId, decodeURIComponent(upload[1])) : handleDownload(request, bucket, userId, decodeURIComponent(download![1]));
}

async function handleUpload(request: Request, bucket: R2BucketLike, userId: string, noteId: string): Promise<Response> {
  const ip = request.headers.get(process.env.CLIENT_IP_HEADER || 'cf-connecting-ip') ?? 'unknown';
  if (!(await uploadRateLimit.check(ip))) return json(429, { error: TOO_MANY_REQUESTS });

  const check = checkRawUpload({
    contentType: request.headers.get('content-type'),
    contentLength: request.headers.get('content-length'),
    filename: request.headers.get('x-filename'),
    waveformPeaks: request.headers.get('x-waveform-peaks'),
  });
  if (!check.ok) return json(check.status, { error: check.error });
  if (!request.body) return json(411, { error: 'No file provided.' });

  const refusal = await uploadRefusal(userId, noteId);
  if (refusal) return json(refusal.status, { error: refusal.error });

  const { meta } = check;
  const key = newAttachmentKey(userId, noteId, meta);
  try {
    // FixedLengthStream gives R2 the length it needs up front, and errors if the client sends
    // more or fewer bytes than it declared -- the same guarantee the Node route counts for.
    await bucket.put(key.storageKey, request.body.pipeThrough(new FixedLengthStream(meta.sizeBytes)), {
      httpMetadata: { contentType: meta.mimeType },
    });
  } catch (err) {
    console.error('Upload attachment to R2 failed:', err);
    await bucket.delete(key.storageKey).catch(() => {});
    return json(400, { error: 'Upload was incomplete. Please try again.' });
  }

  try {
    const row = await insertAttachment(userId, noteId, meta, key);
    return json(201, { attachment: attachmentToApi(row) });
  } catch (err) {
    console.error('Upload attachment failed:', err);
    await bucket.delete(key.storageKey).catch(() => {});
    return json(500, { error: 'Something went wrong. Please try again.' });
  }
}

async function handleDownload(request: Request, bucket: R2BucketLike, userId: string, attachmentId: string): Promise<Response> {
  const found = await servableAttachment(userId, attachmentId);
  if (!('row' in found)) return json(found.status, { error: found.error });
  const { row } = found;

  const size = row.sizeBytes;
  const range = size > 0 ? parseRangeHeader(request.headers.get('range') ?? undefined, size) : null;
  const headers = new Headers([...securityHeaderList(), ...attachmentFileHeaders(row)]);
  if (range === 'unsatisfiable') {
    headers.set('Content-Range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }

  const object = await bucket.get(row.storageKey, range ? { range: { offset: range.start, length: range.end - range.start + 1 } } : undefined);
  if (!object) return json(404, { error: 'Attachment file not found.' });

  const body = request.method === 'HEAD' ? null : object.body;
  if (range) {
    headers.set('Content-Range', `bytes ${range.start}-${range.end}/${object.size}`);
    headers.set('Content-Length', String(range.end - range.start + 1));
    return new Response(body, { status: 206, headers });
  }
  headers.set('Content-Length', String(object.size));
  return new Response(body, { status: 200, headers });
}

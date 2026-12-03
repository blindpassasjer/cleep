// Cloudflare Workers entry (see wrangler.jsonc and docs/cloudflare.md). The same Express app as
// Docker, with the Cloudflare pieces swapped in before it handles anything:
//
//   database      D1, through drizzle, with the SQLite table definitions (server/db/tables.ts)
//   attachments   chunks in a Durable Object per user (no card needed), or R2 when an ATTACHMENTS
//                 bucket is bound -- uploads and downloads bypass Express (cloudflare/attachmentHandlers.ts)
//   rate limits   Workers Rate Limiting bindings
//   link previews fetch() instead of node:http with DNS pinning
//   trash purge   an hourly Cron Trigger instead of setInterval
//
// The frontend is served by Workers static assets; only /api/* reaches this code.
import { env } from 'cloudflare:workers';
import { handleAsNodeRequest } from 'cloudflare:node';
import { drizzle } from 'drizzle-orm/d1';
import { createApp } from './app.js';
import { setDb, type Db } from './db/client.js';
import { switchToSqliteTables } from './db/tables.js';
import { setStorage } from './storage/index.js';
import { setRateLimitBackend } from './middleware/rateLimit.js';
import { setOutbound } from './lib/outbound.js';
import { purgeExpiredTrash } from './db/purgeTrash.js';
import { bootstrapAdmin } from './db/bootstrapAdmin.js';
import { createR2StorageAdapter, type R2BucketLike } from './cloudflare/r2Storage.js';
import { createBindingRateLimitBackend, type RateLimitBinding } from './cloudflare/rateLimitBackend.js';
import { workerOutbound } from './cloudflare/outbound.js';
import { handleAttachmentRequest } from './cloudflare/attachmentHandlers.js';
import { createChunkedBucket, type ChunkStore } from './cloudflare/chunkedBucket.js';

export { FileStore } from './cloudflare/fileStore.js';

interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): ChunkStore;
}

interface Env {
  DB: unknown;
  /** R2, when the account has it enabled (it needs a card on file). */
  ATTACHMENTS?: R2BucketLike;
  /** The FileStore Durable Object, used when there's no R2 bucket. */
  FILES?: DurableObjectNamespaceLike;
  RL_AUTH?: RateLimitBinding;
  RL_UPLOAD?: RateLimitBinding;
  RL_NOTE_LOCK?: RateLimitBinding;
  RL_LINK_PREVIEW?: RateLimitBinding;
}

const bindings = env as unknown as Env;

function attachmentBucket(): R2BucketLike {
  if (bindings.ATTACHMENTS) return bindings.ATTACHMENTS;
  const files = bindings.FILES;
  if (!files) throw new Error('No attachment storage bound: add the FILES Durable Object or an ATTACHMENTS R2 bucket.');
  // Storage keys start with the owner's user id, so each user's files live in their own object.
  return createChunkedBucket((key) => files.get(files.idFromName(key.split('/')[0])));
}
const bucket = attachmentBucket();

// Worker-appropriate defaults; any of them can be overridden with a var or secret of the same name.
const DEFAULTS: Record<string, string> = {
  PASSWORD_HASH: 'pbkdf2',
  CLIENT_IP_HEADER: 'cf-connecting-ip',
  COOKIE_SECURE: 'true',
  LOCK_ATTACHMENT_MAX_MB: '8',
  // Without R2 every upload passes through the Worker in 1MB pieces; keep each one small.
  ...(bindings.ATTACHMENTS ? {} : { ATTACHMENT_MAX_MB: '25' }),
};
for (const [name, value] of Object.entries(DEFAULTS)) process.env[name] ??= value;

setDb(drizzle(bindings.DB as never) as unknown as Db);
switchToSqliteTables();
setStorage(createR2StorageAdapter(bucket));
setRateLimitBackend(
  createBindingRateLimitBackend({
    auth: bindings.RL_AUTH,
    upload: bindings.RL_UPLOAD,
    noteLock: bindings.RL_NOTE_LOCK,
    linkPreview: bindings.RL_LINK_PREVIEW,
  }),
);
setOutbound(workerOutbound);

// handleAsNodeRequest routes a fetch Request to a server "listening" on this port inside the isolate.
const PORT = 8787;
createApp({ serveFrontend: false }).listen(PORT);

// The first admin comes from the ADMIN_EMAIL / ADMIN_PASSWORD secrets, created on first request
// (once per isolate; after that it's a single indexed lookup that finds the account).
let adminReady: Promise<void> | null = null;
function ensureAdmin(): Promise<void> {
  adminReady ??= bootstrapAdmin().catch((err) => {
    adminReady = null;
    console.error('bootstrapAdmin failed:', err);
  });
  return adminReady;
}

function missingSecret(): Response | null {
  if (process.env.SESSION_SECRET) return null;
  return Response.json({ error: 'Server is not configured: set the SESSION_SECRET secret (see docs/cloudflare.md).' }, { status: 500 });
}

export default {
  async fetch(request: Request): Promise<Response> {
    const misconfigured = missingSecret();
    if (misconfigured) return misconfigured;
    await ensureAdmin();
    return (await handleAttachmentRequest(request, bucket)) ?? handleAsNodeRequest(PORT, request);
  },

  async scheduled(_controller: unknown, _env: unknown, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(purgeExpiredTrash().then(() => undefined));
  },
};

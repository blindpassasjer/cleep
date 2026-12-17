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
import { applyD1Migrations, type D1Like } from './cloudflare/d1Migrator.js';
import { MIGRATIONS } from './cloudflare/d1Migrations.js';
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

// handleAsNodeRequest routes a fetch Request to a server "listening" on this port inside the isolate.
const PORT = 8787;

let bucket: R2BucketLike | null = null;

/**
 * Wires the app to its bindings. Runs on the first request (not at module load): when Cloudflare
 * validates an upload it evaluates the module without the bindings attached, so nothing at the
 * top level may depend on them.
 */
function configure(): R2BucketLike {
  if (bucket) return bucket;

  let attachments: R2BucketLike;
  if (bindings.ATTACHMENTS) {
    attachments = bindings.ATTACHMENTS;
  } else {
    const files = bindings.FILES;
    if (!files) throw new Error('No attachment storage bound: add the FILES Durable Object or an ATTACHMENTS R2 bucket.');
    // Storage keys start with the owner's user id, so each user's files live in their own object.
    attachments = createChunkedBucket((key) => files.get(files.idFromName(key.split('/')[0])));
  }

  // Worker-appropriate defaults; any of them can be overridden with a var or secret of the same name.
  const defaults: Record<string, string> = {
    PASSWORD_HASH: 'pbkdf2',
    CLIENT_IP_HEADER: 'cf-connecting-ip',
    COOKIE_SECURE: 'true',
    LOCK_ATTACHMENT_MAX_MB: '8',
    // Without R2 every upload passes through the Worker in 1MB pieces; keep each one small.
    ...(bindings.ATTACHMENTS ? {} : { ATTACHMENT_MAX_MB: '25' }),
  };
  for (const [name, value] of Object.entries(defaults)) process.env[name] ??= value;

  setDb(drizzle(bindings.DB as never) as unknown as Db);
  switchToSqliteTables();
  setStorage(createR2StorageAdapter(attachments));
  setRateLimitBackend(
    createBindingRateLimitBackend({
      auth: bindings.RL_AUTH,
      upload: bindings.RL_UPLOAD,
      noteLock: bindings.RL_NOTE_LOCK,
      linkPreview: bindings.RL_LINK_PREVIEW,
    }),
  );
  setOutbound(workerOutbound);
  createApp({ serveFrontend: false }).listen(PORT);

  bucket = attachments;
  return attachments;
}

// Once per isolate, before the first request: apply any pending D1 migrations (so a deploy needs
// nothing beyond `wrangler deploy`), then create the first admin from the ADMIN_EMAIL /
// ADMIN_PASSWORD secrets if it doesn't exist yet. Afterwards this is a resolved promise.
let ready: Promise<void> | null = null;
function ensureReady(): Promise<void> {
  ready ??= (async () => {
    const ran = await applyD1Migrations(bindings.DB as D1Like, MIGRATIONS);
    if (ran.length) console.log(`Applied D1 migrations: ${ran.join(', ')}`);
    await bootstrapAdmin().catch((err) => console.error('bootstrapAdmin failed:', err));
  })().catch((err) => {
    ready = null; // retry on the next request
    throw err;
  });
  return ready;
}

function missingSecret(): Response | null {
  if (process.env.SESSION_SECRET) return null;
  return Response.json({ error: 'Server is not configured: set the SESSION_SECRET secret (see docs/cloudflare.md).' }, { status: 500 });
}

export default {
  async fetch(request: Request): Promise<Response> {
    const attachments = configure();
    const misconfigured = missingSecret();
    if (misconfigured) return misconfigured;
    try {
      await ensureReady();
    } catch (err) {
      console.error('Database migration failed:', err);
      return Response.json({ error: 'The database could not be prepared. Check the Worker logs.' }, { status: 503 });
    }
    return (await handleAttachmentRequest(request, attachments)) ?? handleAsNodeRequest(PORT, request);
  },

  async scheduled(_controller: unknown, _env: unknown, ctx: ExecutionContext): Promise<void> {
    configure();
    ctx.waitUntil(ensureReady().then(() => purgeExpiredTrash()).then(() => undefined));
  },
};

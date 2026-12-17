// Minimal declarations for the Workers runtime modules the Cloudflare entry imports. The full
// @cloudflare/workers-types library isn't added to the server's TypeScript config because its
// globals clash with @types/node, which the rest of the server is written against.
declare module 'cloudflare:node' {
  export function handleAsNodeRequest(port: number, request: Request): Promise<Response>;
}

declare module 'cloudflare:workers' {
  export const env: Record<string, unknown>;
  export abstract class DurableObject {
    protected ctx: unknown;
    protected env: unknown;
    constructor(ctx: unknown, env: unknown);
  }
}

declare class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(expectedLength: number | bigint);
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

// Wrangler bundles .sql files as text (the D1 migrations the Worker applies itself).
declare module '*.sql' {
  const text: string;
  export default text;
}

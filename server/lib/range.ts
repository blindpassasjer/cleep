/**
 * Parses a single-range `Range: bytes=...` header against a known size. Returns null for "no
 * usable range" (absent, multi-range, or malformed -- the caller then sends the whole file) and
 * 'unsatisfiable' when the range starts past the end (-> 416).
 */
export function parseRangeHeader(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return null;

  let start: number;
  let end: number;
  if (rawStart === '') {
    // Suffix range: the last N bytes.
    const suffix = Number(rawEnd);
    if (suffix === 0) return 'unsatisfiable';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
    return start >= size ? 'unsatisfiable' : null;
  }
  if (start >= size) return 'unsatisfiable';
  return { start, end };
}

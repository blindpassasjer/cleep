import { afterEach, describe, expect, it, vi } from 'vitest';
import { orderChecklistItems } from './orderChecklistItems';
import { completedItemMatches } from './completedItemMatches';
import { isBlocksEmpty, isRichContentEmpty } from './isRichContentEmpty';
import { formatElapsed } from './formatElapsed';
import { formatRelative } from './formatDate';
import { uuid } from './uuid';
import type { ChecklistItem } from '../types';

const item = (id: string, text: string, checked = false): ChecklistItem => ({ id, text, checked });

describe('orderChecklistItems', () => {
  it('moves checked items to the bottom, keeping each group in stored order', () => {
    const items = [item('a', 'A', true), item('b', 'B'), item('c', 'C', true), item('d', 'D')];
    expect(orderChecklistItems(items).map((i) => i.id)).toEqual(['b', 'd', 'a', 'c']);
  });
});

describe('completedItemMatches', () => {
  const items = [item('a', 'Tomatoes 8x', true), item('b', 'tomato soup'), item('c', 'Potatoes', true)];

  it('matches checked items by case-insensitive substring', () => {
    expect(completedItemMatches(items, ' TOMA ').map((i) => i.id)).toEqual(['a']);
    expect(completedItemMatches(items, 'atoes').map((i) => i.id)).toEqual(['a', 'c']);
  });

  it('needs at least two characters', () => {
    expect(completedItemMatches(items, 't')).toEqual([]);
  });

  it('respects the limit', () => {
    expect(completedItemMatches(items, 'atoes', 1)).toHaveLength(1);
  });
});

describe('isRichContentEmpty / isBlocksEmpty', () => {
  it.each(['', '   ', '<br>', '<div><br></div>', '<p> </p>'])('treats %j as empty', (html) => {
    expect(isRichContentEmpty(html)).toBe(true);
  });

  it('treats text or an image as content', () => {
    expect(isRichContentEmpty('<p>x</p>')).toBe(false);
    expect(isRichContentEmpty('<img src="/a.png">')).toBe(false);
  });

  it('checks every block', () => {
    expect(
      isBlocksEmpty([
        { id: '1', type: 'text', html: '<br>' },
        { id: '2', type: 'checklist', items: [item('a', '  ')] },
      ]),
    ).toBe(true);
    expect(isBlocksEmpty([{ id: '2', type: 'checklist', items: [item('a', 'milk')] }])).toBe(false);
  });
});

describe('formatElapsed', () => {
  it('formats as m:ss', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(65_999)).toBe('1:05');
    expect(formatElapsed(600_000)).toBe('10:00');
  });
});

describe('formatRelative', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses short relative units for recent times', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    expect(formatRelative(ago(10_000))).toBe('just now');
    expect(formatRelative(ago(45_000))).toBe('45s ago');
    expect(formatRelative(ago(5 * 60_000))).toBe('5m ago');
    expect(formatRelative(ago(3 * 3_600_000))).toBe('3h ago');
    expect(formatRelative(ago(2 * 86_400_000))).toBe('2d ago');
  });
});

describe('uuid', () => {
  const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it('returns a v4 uuid', () => {
    expect(uuid()).toMatch(V4);
  });

  it('falls back to getRandomValues when randomUUID is unavailable (plain-http LAN installs)', () => {
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      const a = uuid();
      expect(a).toMatch(V4);
      expect(uuid()).not.toBe(a);
    } finally {
      Object.defineProperty(crypto, 'randomUUID', { value: original, configurable: true });
    }
  });
});

import { describe, expect, it } from 'vitest';
import { findMatches } from './findInBlocks';
import type { NoteBlock } from '../types';

const blocks: NoteBlock[] = [
  { id: 't1', type: 'text', html: '<p>Apple <strong>pie</strong>, apple tart</p>' },
  {
    id: 'c1',
    type: 'checklist',
    items: [
      { id: 'i1', text: 'Green apples', checked: false },
      { id: 'i2', text: 'Flour', checked: true },
    ],
  },
];

describe('findMatches', () => {
  it('returns case-insensitive matches in block then item order', () => {
    expect(findMatches(blocks, 'APPLE')).toEqual([
      { blockId: 't1', blockType: 'text', start: 0, length: 5 },
      { blockId: 't1', blockType: 'text', start: 11, length: 5 },
      { blockId: 'c1', blockType: 'checklist', itemId: 'i1', start: 6, length: 5 },
    ]);
  });

  it('matches rendered text, not markup', () => {
    expect(findMatches(blocks, 'strong')).toEqual([]);
  });

  it('returns nothing for a blank query', () => {
    expect(findMatches(blocks, '   ')).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import { extractLinks } from './extractLinks';

describe('extractLinks', () => {
  it('finds links in the title and in rich-text content', () => {
    expect(
      extractLinks({ title: 'See https://a.test', content: '<p>and <b>https://b.test/page</b></p>' }),
    ).toEqual(['https://a.test', 'https://b.test/page']);
  });

  it('trims sentence punctuation and unbalanced closing parens', () => {
    expect(extractLinks({ title: '', content: 'Read (https://a.test/x). Then https://b.test!' })).toEqual([
      'https://a.test/x',
      'https://b.test',
    ]);
  });

  it('keeps balanced parens inside the URL', () => {
    expect(extractLinks({ title: '', content: 'https://en.wikipedia.org/wiki/Foo_(bar)' })).toEqual([
      'https://en.wikipedia.org/wiki/Foo_(bar)',
    ]);
  });

  it('dedupes and caps at three links', () => {
    const content = ['https://a.test', 'https://a.test', 'https://b.test', 'https://c.test', 'https://d.test'].join(' ');
    expect(extractLinks({ title: '', content })).toEqual(['https://a.test', 'https://b.test', 'https://c.test']);
  });

  it('ignores non-http schemes', () => {
    expect(extractLinks({ title: 'ftp://x.test mailto:a@b.test', content: '' })).toEqual([]);
  });
});

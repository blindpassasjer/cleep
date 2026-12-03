import { describe, expect, it } from 'vitest';
import { sanitizeHtml } from './sanitizeHtml';

describe('sanitizeHtml', () => {
  it('keeps allowed formatting tags', () => {
    expect(sanitizeHtml('<p><b>bold</b> <i>it</i> <u>u</u></p><ul><li>one</li></ul>')).toBe(
      '<p><b>bold</b> <i>it</i> <u>u</u></p><ul><li>one</li></ul>',
    );
  });

  it('drops script and style elements along with their content', () => {
    expect(sanitizeHtml('hi<script>alert(1)</script><style>body{}</style>!')).toBe('hi!');
  });

  it('unwraps disallowed tags but keeps their text', () => {
    expect(sanitizeHtml('<a href="https://x.test">link</a> <iframe></iframe>text')).toBe('link text');
  });

  it('strips every attribute from non-image elements', () => {
    expect(sanitizeHtml('<div onclick="x()" style="color:red" class="c">a</div>')).toBe('<div>a</div>');
  });

  it('keeps only src and alt on images', () => {
    expect(sanitizeHtml('<img src="https://x.test/a.png" alt="A" onerror="x()" width="5">')).toBe(
      '<img src="https://x.test/a.png" alt="A">',
    );
    expect(sanitizeHtml('<img src="/api/attachments/1">')).toBe('<img src="/api/attachments/1">');
  });

  it.each(['javascript:alert(1)', 'data:image/png;base64,AAAA', '//evil.test/x.png'])(
    'rejects unsafe image src %s',
    (src) => {
      expect(sanitizeHtml(`<img src="${src}">`)).toBe('<img>');
    },
  );
});

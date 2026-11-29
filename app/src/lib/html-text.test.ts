import { describe, expect, it } from 'vitest';
import { stripHtmlToText } from './html-text';

describe('stripHtmlToText', () => {
  it('strips standard HTML tags while preserving word boundaries', () => {
    expect(stripHtmlToText('<h1>Spicebush Montessori</h1><p>Welcome&nbsp;families!</p>')).toBe(
      'Spicebush Montessori Welcome families!'
    );
  });

  it('drops script, style, and noscript blocks including malformed closing tags with whitespace', () => {
    const html = [
      '<p>Before</p>',
      '<script type="text/javascript">alert("xss");</script >',
      '<style>.a { color: red; }</style   >',
      '<noscript>Enable JS</noscript\n>',
      '<p>After</p>'
    ].join('');

    expect(stripHtmlToText(html)).toBe('Before After');
  });

  it('drops unclosed script blocks safely when HTML is truncated', () => {
    expect(stripHtmlToText('<p>Visible</p><script>const secret = 1;')).toBe('Visible');
  });

  it('decodes entities in a single pass without double-unescaping', () => {
    expect(stripHtmlToText('Tom &amp; Jerry &quot;quote&quot; &#39;ok&#39;')).toBe(
      'Tom & Jerry "quote" \'ok\''
    );
    expect(stripHtmlToText('&amp;quot; &amp;lt;script&amp;gt; &amp;#39;')).toBe(
      '&quot; &lt;script&gt; &#39;'
    );
  });

  it('returns empty string for empty or tag-only input', () => {
    expect(stripHtmlToText('')).toBe('');
    expect(stripHtmlToText('<div><span>   </span></div>')).toBe('');
  });
});

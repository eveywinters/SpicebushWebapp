const SKIPPED_HTML_TAGS = new Set(['script', 'style', 'noscript']);

const HTML_ENTITY_MAP: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&lt;': '<',
  '&gt;': '>'
};

const readTagName = (html: string, start: number): { name: string; isClosing: boolean } => {
  let i = start;
  let isClosing = false;
  if (html[i] === '/') {
    isClosing = true;
    i += 1;
  }
  while (i < html.length && /\s/.test(html[i])) {
    i += 1;
  }
  const nameStart = i;
  while (i < html.length && /[a-zA-Z0-9-]/.test(html[i])) {
    i += 1;
  }
  return {
    name: html.slice(nameStart, i).toLowerCase(),
    isClosing
  };
};

/**
 * Extracts visible plain text from an HTML snippet for prompt/signal analysis.
 *
 * Uses a single-pass tag scanner (skipping `<script>`, `<style>`, and `<noscript>`
 * blocks, including closing tags with trailing whitespace/attributes like
 * `</script >`) and single-pass HTML entity decoding so entities are never
 * double-unescaped.
 */
export const stripHtmlToText = (html: string): string => {
  if (!html) return '';

  const chunks: string[] = [];
  let skippingTag: string | null = null;
  let cursor = 0;

  while (cursor < html.length) {
    const tagStart = html.indexOf('<', cursor);
    if (tagStart === -1) {
      if (!skippingTag) {
        chunks.push(html.slice(cursor));
      }
      break;
    }

    if (!skippingTag && tagStart > cursor) {
      chunks.push(html.slice(cursor, tagStart));
    }

    const tagEnd = html.indexOf('>', tagStart + 1);
    if (tagEnd === -1) {
      // Unclosed tag at the end of a truncated HTML snippet; drop the remainder safely.
      break;
    }

    const { name, isClosing } = readTagName(html, tagStart + 1);

    if (skippingTag) {
      if (isClosing && name === skippingTag) {
        skippingTag = null;
        chunks.push(' ');
      }
    } else if (!isClosing && SKIPPED_HTML_TAGS.has(name)) {
      skippingTag = name;
      chunks.push(' ');
    } else {
      chunks.push(' ');
    }

    cursor = tagEnd + 1;
  }

  return chunks
    .join('')
    .replace(
      /&(nbsp|amp|quot|#39|lt|gt);/gi,
      match => HTML_ENTITY_MAP[match.toLowerCase()] ?? match
    )
    .replace(/\s+/g, ' ')
    .trim();
};

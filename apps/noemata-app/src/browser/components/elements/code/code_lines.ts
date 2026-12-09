/** Escapes text for insertion into HTML. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

const SPAN_TAG = /<span[^>]*>|<\/span>/g;

/**
 * Splits highlighted HTML into one HTML string per source line. A `<span>`
 * that spans lines is closed at the end of each line and reopened at the
 * start of the next, so every line is well-formed on its own. The input holds
 * only `<span>` elements and escaped text, as highlight.js produces.
 */
export function splitHighlightedLines(html: string): string[] {
  const open: string[] = [];
  return html.split('\n').map((raw) => {
    const prefix = open.join('');
    for (const [tag] of raw.matchAll(SPAN_TAG)) {
      if (tag === '</span>') {
        open.pop();
      } else {
        open.push(tag);
      }
    }
    return `${prefix}${raw}${'</span>'.repeat(open.length)}`;
  });
}

/** Width of a tab in leading whitespace, matching the default CSS `tab-size`. */
const TAB_WIDTH = 8;

/** The width of a line's leading spaces and tabs, in characters. */
export function leadingIndentWidth(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === ' ') {
      width += 1;
    } else if (char === '\t') {
      width += TAB_WIDTH;
    } else {
      break;
    }
  }
  return width;
}

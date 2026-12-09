import MarkdownIt from 'markdown-it';

/** The URL scheme of a Markdown link to a frame route, as in `[Hosts](frame:@opentelemetry/hosts)`. */
export const FRAME_LINK_SCHEME = 'frame:';

const md = new MarkdownIt();

const FRAME_LINK_PATTERN = /\[([^\]]*)\]\(frame:([^)\s]+)\)/g;

/**
 * The distinct targets of `frame:` links in the prose of `text`, without the
 * scheme, in document order. Links in code blocks and fences are not targets.
 */
export function markdownFrameLinks(text: string): string[] {
  const targets = new Set<string>();
  replaceFrameLinks(text, (target) => {
    targets.add(target);
    return null;
  });
  return [...targets];
}

/**
 * Rewrites each `[label](frame:target)` link in the prose of `text` to link to
 * `replace(target)`, or to the bare label when `replace` returns `null`. Lines
 * in code blocks and fences stay unchanged.
 */
export function replaceFrameLinks(
  text: string,
  replace: (target: string) => string | null,
): string {
  if (!text.includes(`](${FRAME_LINK_SCHEME}`)) {
    return text;
  }
  const code = codeLines(text);
  return text
    .split('\n')
    .map((line, index) =>
      code.has(index)
        ? line
        : line.replace(FRAME_LINK_PATTERN, (_, label: string, target: string) => {
            const href = replace(target);
            return href === null ? label : `[${label}](${href})`;
          }),
    )
    .join('\n');
}

/** The indexes of the lines of `text` in code blocks and fences. */
function codeLines(text: string): Set<number> {
  const lines = new Set<number>();
  for (const token of md.parse(text, {})) {
    if ((token.type === 'fence' || token.type === 'code_block') && token.map !== null) {
      for (let line = token.map[0]; line < token.map[1]; line++) {
        lines.add(line);
      }
    }
  }
  return lines;
}

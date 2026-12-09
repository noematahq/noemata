import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

/**
 * A document's parsed leading YAML frontmatter (the `---` … `---` block) plus the
 * body after it. `data` is `{}` when there is no frontmatter, or when it is
 * malformed — a bad block is treated as no metadata rather than throwing, so a
 * document always renders.
 */
export interface Frontmatter {
  data: Record<string, unknown>;
  body: string;
}

/**
 * The leading frontmatter fence at the very start of a document: `---`, the YAML
 * block, then a closing `---` ending in a newline or EOF. Tolerates a leading
 * BOM, CRLF line endings, and trailing spaces on the fence lines.
 */
const FENCE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Read a YAML object value, or `{}` for anything else (scalar/list/null). */
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Split a document into its leading YAML frontmatter (parsed) and its body. The
 * single blank line authors put between the closing fence and the body is
 * dropped so the body reads cleanly and round-trips through
 * {@link serializeFrontmatter}.
 */
/** The body after a matched frontmatter fence, minus the blank line separating them. */
function bodyAfter(text: string, match: RegExpExecArray): string {
  return text.slice(match[0].length).replace(/^\r?\n/, '');
}

export function parseFrontmatter(text: string): Frontmatter {
  const match = FENCE.exec(text);
  if (!match) {
    return { data: {}, body: text };
  }
  let data: Record<string, unknown> = {};
  try {
    data = asRecord(parseYaml(match[1]));
  } catch {
    // Malformed frontmatter → no metadata; fall through with the body intact.
  }
  return { data, body: bodyAfter(text, match) };
}

/**
 * Serialize frontmatter `data` above `body`, or just `body` when there are no
 * keys. String values are double-quoted so timestamps and punctuation never
 * change meaning, and the result round-trips through {@link parseFrontmatter}.
 */
export function serializeFrontmatter(data: Record<string, unknown>, body: string): string {
  if (Object.keys(data).length === 0) {
    return body;
  }
  const yaml = stringifyYaml(data, {
    defaultStringType: 'QUOTE_DOUBLE',
    defaultKeyType: 'PLAIN',
  }).trimEnd();
  return `---\n${yaml}\n---\n\n${body}`;
}

/**
 * Strip a document's leading YAML frontmatter, returning just the body.
 * Frontmatter (e.g. `title`/`description`) is metadata, not prose, so it is
 * removed before rendering rather than shown inline. Parses only the fence
 * boundary, not the YAML body — it runs on the render path, where the data is
 * unused.
 */
export function stripFrontmatter(text: string): string {
  const match = FENCE.exec(text);
  return match ? bodyAfter(text, match) : text;
}

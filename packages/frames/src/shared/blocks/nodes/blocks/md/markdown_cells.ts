import MarkdownIt from 'markdown-it';
import { parseFenceMeta, type FenceValue } from './fence_meta.ts';

export { stripFrontmatter } from './frontmatter.ts';

/**
 * The info-string language that marks a fenced code block as an embedded
 * `@block/*` cell, e.g.:
 *
 * ```block frame="services/checkout" from="…" to="…"
 * { "@block/plot": { ... } }
 * ```
 *
 * The fence body is the raw source of a single `@block/*` definition (JSON); any
 * attributes after the language word bind the cell to a frame/time window.
 */
const MARKDOWN_BLOCK_LANG = 'block';

/**
 * The info-string language that marks a fenced code block as an embedded SQL
 * cell, e.g.:
 *
 * ```sql frame="services/checkout" from="…" to="…"
 * SELECT ServiceName, count() FROM spans GROUP BY ServiceName
 * ```
 *
 * The fence body is a raw SQL query; it reduces to a `@block/table` over the
 * query, bound to the same `frame`/time window via its fence attributes.
 */
const MARKDOWN_SQL_LANG = 'sql';

/** Which embedded cell a fence carries — a `@block/*` definition or a SQL query. */
export type CellLang = 'block' | 'sql';

/** Shared parser instance — stateless across calls. */
const md = new MarkdownIt();

/** First whitespace-delimited word of a fence info string (the "language"). */
function fenceLang(info: string): string {
  return info.trim().split(/\s+/, 1)[0] ?? '';
}

/**
 * The embedded-cell language a fence info string carries, or `null` for a plain
 * code fence the notebook leaves as prose. The single source of truth for "is
 * this fence a cell", shared by the engine reducer and the editor so both agree
 * on which fences become cells (and in what order).
 */
export function cellFenceLang(info: string): CellLang | null {
  const lang = fenceLang(info);
  return lang === MARKDOWN_BLOCK_LANG || lang === MARKDOWN_SQL_LANG ? lang : null;
}

/**
 * Normalize an untyped persisted `lang` value (e.g. a ProseMirror node attribute)
 * to a {@link CellLang}, defaulting to `'block'`. The counterpart to
 * {@link cellFenceLang} for the editor's node attrs, so the `block`-vs-`sql`
 * decision lives in one place rather than scattered inline ternaries.
 */
export function cellLang(value: unknown): CellLang {
  return value === MARKDOWN_SQL_LANG ? 'sql' : 'block';
}

/** One embedded cell fence: its body, language, and the attributes from its info string. */
export interface NotebookCell {
  source: string;
  lang: CellLang;
  meta: Record<string, FenceValue>;
}

/**
 * Each top-level ```block / ```sql fence in a Markdown document, in order, as
 * its body plus its language and the metadata parsed from its info string. Only
 * `level === 0` fences count — a cell fence nested in a list or blockquote stays
 * prose, since the engine can only host a block at the document root, and the
 * renderer maps the same top-level fences to cells.
 *
 * The trailing newline markdown-it leaves on a fence body is stripped so the
 * cell's source reads cleanly (JSON/SQL parsing tolerates it either way).
 */
export function markdownCells(text: string): NotebookCell[] {
  return md.parse(text, {}).flatMap((token) => {
    if (token.type !== 'fence' || token.level !== 0) {
      return [];
    }
    const lang = cellFenceLang(token.info);
    if (lang === null) {
      return [];
    }
    return [
      {
        source: token.content.replace(/\n+$/, ''),
        lang,
        meta: parseFenceMeta(token.info),
      },
    ];
  });
}

/**
 * Returns `text` with the body of each top-level cell fence replaced by
 * `replace`'s result. A `null` result keeps the fence as authored. The fence
 * lines and all text outside cell bodies stay unchanged.
 */
export function replaceCellSources(
  text: string,
  replace: (cell: NotebookCell) => string | null,
): string {
  const lines = text.split('\n');
  let changed = false;
  // Last fence first, so a replacement does not move the lines of earlier fences.
  for (const token of md.parse(text, {}).reverse()) {
    if (token.type !== 'fence' || token.level !== 0 || token.map === null) {
      continue;
    }
    const lang = cellFenceLang(token.info);
    if (lang === null) {
      continue;
    }
    const source = token.content.replace(/\n+$/, '');
    const next = replace({ source, lang, meta: parseFenceMeta(token.info) });
    if (next === null) {
      continue;
    }
    // `content` ends with a newline per body line; the opening fence is line `map[0]`.
    const bodyLines = token.content.split('\n').length - 1;
    lines.splice(token.map[0] + 1, bodyLines, ...next.split('\n'));
    changed = true;
  }
  return changed ? lines.join('\n') : text;
}

/**
 * The fence attributes that change a cell's *reduced output* — the bindings
 * `applyFenceContext` wraps the cell in. Everything else a fence carries (notably
 * `title`) is display-only and doesn't affect what the engine renders. Single
 * source of truth for "what identifies a cell's render", shared by the engine's
 * per-cell memo key and the editor's run-body change gate (both via
 * {@link cellRenderKey}) so the two can't drift.
 */
const RENDER_FENCE_ATTRS = ['frame', 'from', 'to'] as const;

/** Field separator for {@link cellRenderKey} — a control char (US) absent from cell source/bindings. */
const FIELD_SEP = String.fromCharCode(31);

/**
 * A stable key over everything that determines a cell's reduced output: its
 * language, source, and render-affecting fence bindings ({@link RENDER_FENCE_ATTRS}),
 * in a fixed order. Two cells with the same key reduce to the same block. Fields
 * are joined by a control char (US) that's vanishingly unlikely in cell source or
 * a binding; a collision would only cost a redundant re-resolve, never a wrong render.
 */
export function cellRenderKey(
  lang: CellLang,
  source: string,
  meta: Readonly<Record<string, FenceValue | undefined>>,
): string {
  const bindings = RENDER_FENCE_ATTRS.map((key) => {
    const value = meta[key];
    return typeof value === 'string' ? value : '';
  });
  return [lang, source, ...bindings].join(FIELD_SEP);
}

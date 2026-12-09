import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';

/**
 * Pretty-print a SQL statement for display (multi-line `WITH`/`SELECT`) through
 * the dialect's printer. Falls back to the original text when the parser can't
 * read it — a compiled fragment or a non-SQL source shows unchanged rather
 * than erroring.
 *
 * The statement arrives with its bound values already substituted in (they are
 * inlined where each layer is rendered, before capture), so this only has
 * layout to do.
 */
export function formatSqlForDisplay(sql: string): string {
  return clickhouseDialect.format(sql);
}

/**
 * Lines of an authored snippet the panel shows before clipping. Shared by every
 * snippet surface so the same block reads the same length wherever it appears.
 */
export const SNIPPET_MAX_LINES = 8;

/** Clips `code` to `maxLines` lines, appending an ellipsis line when cut. */
export function clipLines(code: string, maxLines: number): string {
  const lines = code.split('\n');
  if (lines.length <= maxLines) {
    return code;
  }
  return [...lines.slice(0, maxLines), '…'].join('\n');
}

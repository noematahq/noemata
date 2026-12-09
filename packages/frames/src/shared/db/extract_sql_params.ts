import type { SQLPlaceholder } from '@noemata/sql/placeholders.ts';
import type { QueryParser } from '@noemata/sql/query_parser.ts';

export interface SQLParam {
  name: string;
  type: string;
}

/**
 * The parameter placeholders `sql` references, in the syntax of `parser`
 * (`{name:Type}` for ClickHouse), deduplicated in encounter order: the
 * name/type projection of {@link QueryParser.scanPlaceholders}, for callers
 * that want the references rather than the offsets to rewrite them.
 */
export function extractSQLParams(parser: QueryParser, sql: string): SQLParam[] {
  return distinctSQLParams(parser.scanPlaceholders(sql));
}

/** The name/type pairs of `placeholders`, deduplicated in encounter order. */
export function distinctSQLParams(placeholders: readonly SQLPlaceholder[]): SQLParam[] {
  const seen = new Set<string>();
  const params: SQLParam[] = [];
  for (const { name, type } of placeholders) {
    const key = `${name}:${type}`;
    if (!seen.has(key)) {
      seen.add(key);
      params.push({ name, type });
    }
  }
  return params;
}

import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';

/**
 * Kinds of catalog entries this module knows how to fetch from
 * `system.completions`. The taxonomy mirrors {@link CompletionKind} but
 * excludes the view-defined kinds (`column`, `value`, `table`, `cte`,
 * `subquery_alias`) — those come from the `DBViewMetadata` data lookups.
 */
type CatalogKind =
  | 'keyword'
  | 'function'
  | 'aggregate'
  | 'table_function'
  | 'setting'
  | 'engine'
  | 'data_type'
  | 'format'
  | 'database';

/**
 * Mapping from our {@link CatalogKind} taxonomy to the `context` strings
 * used by ClickHouse's `system.completions` table (CH 25+, see
 * https://github.com/ClickHouse/ClickHouse/pull/83833).
 *
 * - `aggregate` falls under the generic `function` context — CH does
 *   not separate aggregates from scalar functions in `system.completions`.
 *   The combinator-expanded names (`countIf`, `sumArray`, ...) appear
 *   here automatically, no client-side expansion needed.
 * - `setting` fans out across the four settings-shaped contexts.
 */
const KIND_TO_CH_CONTEXT: Record<CatalogKind, readonly string[]> = {
  keyword: ['keyword'],
  function: ['function', 'table_function'],
  aggregate: ['function'],
  table_function: ['table_function'],
  setting: ['setting', 'merge_tree_setting', 'format_setting', 'server_setting'],
  engine: ['table_engine'],
  data_type: ['data_type'],
  format: ['format'],
  database: ['database'],
};

export interface ClickHouseCatalog {
  /**
   * Lookup catalog entries for a kind. The promise resolves once and
   * caches; subsequent calls return the same list without hitting CH.
   *
   * On failure (e.g. older CH instance without `system.completions`,
   * restricted permissions) the cached result is an empty list so we
   * don't spam the server on every keystroke. Callers should pair this
   * with a static fallback when the dialect-defined entries matter.
   */
  getEntries(kind: CatalogKind, signal: AbortSignal): Promise<ReadonlyArray<string>>;
}

/**
 * Build a {@link ClickHouseCatalog} backed by `system.completions`.
 *
 * The full table is ~6k rows in CH 25.8; one fetch per kind costs
 * little and the data is stable across a session — one cache entry per
 * kind for the lifetime of the engine.
 */
export function createClickHouseCatalog(engine: DBEngine): ClickHouseCatalog {
  const cache = new Map<CatalogKind, Promise<ReadonlyArray<string>>>();

  return {
    getEntries(kind, signal) {
      const cached = cache.get(kind);
      if (cached) {
        return cached;
      }
      const contexts = KIND_TO_CH_CONTEXT[kind];
      const promise = fetchEntries(engine, contexts, signal).catch(() => {
        // First-call failure (missing table, no permissions) caches as
        // `[]` for the rest of this engine's lifetime — re-querying every
        // keystroke would only generate noise. Callers fall back to a
        // static catalog (or noop) when the result is empty.
        return [] as ReadonlyArray<string>;
      });
      cache.set(kind, promise);
      return promise;
    },
  };
}

async function fetchEntries(
  engine: DBEngine,
  contexts: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlyArray<string>> {
  // Inline the context list directly — values come from the hardcoded
  // map above (not user input). SQL-standard doubled-quote escaping
  // shields us from any future context name that happens to contain
  // an apostrophe.
  const inlined = contexts.map((c) => `'${c.replace(/'/g, "''")}'`).join(', ');
  const rows = await engine.query<{ word: string }>(
    {
      sql: `SELECT DISTINCT word FROM system.completions WHERE context IN (${inlined}) ORDER BY word`,
      parameters: {},
    },
    { kind: 'schema', signal },
  );
  return rows.map((r) => r.word);
}

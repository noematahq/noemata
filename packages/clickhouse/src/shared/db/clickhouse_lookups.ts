import type { DBLookupDialect } from '@noemata/frames/shared/db/db_driver.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { DBViewLookups } from '@noemata/frames/shared/db/db_view_metadata.ts';
import type { QueryTextCompletionProvider } from '@noemata/frames/shared/db/query_text_completion.ts';
import { q } from '@noemata/sql/query_node.ts';
import { isTableNotFoundError } from '../clickhouse_errors.ts';
import {
  completeSuggestions,
  type CompleteSuggestionsOptions,
  type SuggestionCatalogs,
} from '../sql_completion/build_suggestions.ts';
import {
  createClickHouseCatalog,
  type ClickHouseCatalog,
} from '../sql_completion/clickhouse_catalog.ts';
import { createClickHouseAutocompletionProvider } from '../sql_completion/complete.ts';
import { tableColumns } from './table_columns.ts';
import { cumulativeCheck, cumulativeSamples } from './cumulative_check.ts';

export interface ClickHouseLookupOptions {
  /** Override the static catalogs the completion draws on. */
  catalogs?: SuggestionCatalogs;
  /** Override the suggestion-completion limits (see {@link CompleteSuggestionsOptions}). */
  completeOptions?: Pick<CompleteSuggestionsOptions, 'limit' | 'functionLimit'>;
  /**
   * Override the `system.completions`-backed catalog. Useful for tests that
   * want deterministic catalog entries without mocking the engine. When
   * omitted, one catalog is built per engine (and silently degrades to empty
   * when the table is unavailable — e.g. older CH instances).
   */
  catalog?: ClickHouseCatalog;
}

/**
 * How ClickHouse spells the metadata lookups ({@link DBLookupDialect}):
 * `DESCRIBE (…)` for a statement's result columns, `toString` for a value as
 * text, `startsWith(lower(…))` / `positionCaseInsensitiveUTF8` for a
 * case-insensitive match, `UNKNOWN_TABLE` for a missing table, and the
 * completion built from the ClickHouse classifier and `system.completions`.
 */
export function createClickHouseLookups(options: ClickHouseLookupOptions = {}): DBLookupDialect {
  const { catalogs: catalogOverrides, completeOptions, catalog: catalogOverride } = options;
  // `system.completions` (CH 25+) is the source of truth for the
  // dialect-defined catalogs we don't ship as static lists — settings,
  // engines, data types, formats, databases. One per engine: the answers are
  // stable across a session.
  const catalogsByEngine = new WeakMap<DBEngine, ClickHouseCatalog>();
  const catalogFor = (engine: DBEngine): ClickHouseCatalog => {
    if (catalogOverride) {
      return catalogOverride;
    }
    let catalog = catalogsByEngine.get(engine);
    if (catalog === undefined) {
      catalog = createClickHouseCatalog(engine);
      catalogsByEngine.set(engine, catalog);
    }
    return catalog;
  };
  const provider = createClickHouseAutocompletionProvider();

  return {
    tableColumns,
    cumulativeCheck,
    cumulativeSamples,
    describe(statement) {
      return { sql: `DESCRIBE (${statement.sql})`, parameters: statement.parameters };
    },
    text(column) {
      return q.uncached.call('toString', [column]);
    },
    matches(text, value, mode) {
      if (mode === 'substring') {
        return q.uncached.binary(
          q.uncached.call('positionCaseInsensitiveUTF8', [text, value]),
          { greater_than: {} },
          q.uncached.number('0'),
        );
      }
      return q.uncached.call('startsWith', [
        q.uncached.call('lower', [text]),
        q.uncached.call('lower', [value]),
      ]);
    },
    isTableNotFound: isTableNotFoundError,
    completion(engine, lookups: DBViewLookups): QueryTextCompletionProvider {
      const chCatalog = catalogFor(engine);
      const catalogs: SuggestionCatalogs = {
        ...catalogOverrides,
        settings:
          catalogOverrides?.settings ?? ((signal) => chCatalog.getEntries('setting', signal)),
        engines: catalogOverrides?.engines ?? ((signal) => chCatalog.getEntries('engine', signal)),
        dataTypes:
          catalogOverrides?.dataTypes ?? ((signal) => chCatalog.getEntries('data_type', signal)),
        formats: catalogOverrides?.formats ?? ((signal) => chCatalog.getEntries('format', signal)),
        databases:
          catalogOverrides?.databases ?? ((signal) => chCatalog.getEntries('database', signal)),
      };
      return {
        classify: (sql, position) => provider.classify(sql, position),
        complete: (context, completeOpts) =>
          completeSuggestions(context, lookups, {
            signal: completeOpts.signal,
            catalogs,
            ...completeOptions,
            ...(completeOpts.columnMode ? { columnMode: completeOpts.columnMode } : {}),
          }),
      };
    },
  };
}

/** The lookups of the ClickHouse driver, with no overrides. */
export const clickhouseLookups: DBLookupDialect = createClickHouseLookups();

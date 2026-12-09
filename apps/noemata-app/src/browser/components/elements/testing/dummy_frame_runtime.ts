import { completeSuggestions } from '@noemata/clickhouse/shared/sql_completion/build_suggestions.ts';
import { createClickHouseAutocompletionProvider } from '@noemata/clickhouse/shared/sql_completion/complete.ts';
import type { DBViewLookups, DBViewMetadata } from '@noemata/frames/shared/db/db_view_metadata.ts';
import type { PageRuntime } from '@noemata/frames/shared/db/frame_resolver.ts';
import {
  embedAndComplete,
  type QueryTextCompletionProvider,
} from '@noemata/frames/shared/db/query_text_completion.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { parameterizedViewOf } from '@noemata/frames/shared/testing/view_fixtures.ts';

/**
 * Storybook stand-ins for the search-flavoured blocks (`@block/search`,
 * `@block/filter_bar`, `@block/query_bar`): a real ClickHouse classifier
 * wired to canned span-ish columns/values, so the popover shows the same
 * suggestion shapes a production frame would — only the data source
 * differs.
 */
const DUMMY_COLUMNS: ReadonlyArray<{ name: string; type: string }> = [
  { name: 'status_code', type: 'UInt16' },
  { name: 'service_name', type: 'LowCardinality(String)' },
  { name: 'span_name', type: 'String' },
  { name: 'span_kind', type: "Enum8('Internal'=0,'Server'=1,'Client'=2)" },
  { name: 'duration_ms', type: 'UInt64' },
  { name: 'is_error', type: 'Bool' },
  { name: 'error_message', type: 'Nullable(String)' },
  { name: 'trace_id', type: 'String' },
  { name: 'parent_span_id', type: 'String' },
  { name: 'http_method', type: 'LowCardinality(String)' },
  { name: 'http_url', type: 'String' },
  { name: 'k8s_namespace', type: 'LowCardinality(String)' },
];

const DUMMY_TABLES = ['spans', 'logs', 'metrics'];

const DUMMY_VALUES: Record<string, string[]> = {
  status_code: ['200', '201', '301', '400', '404', '500', '502', '503'],
  service_name: ['checkout', 'payments', 'inventory', 'shipping', 'auth', 'web'],
  span_kind: ['Internal', 'Server', 'Client'],
  http_method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  k8s_namespace: ['default', 'production', 'staging', 'monitoring'],
};

function createDummyLookups(): DBViewLookups {
  return {
    async columns({ field }) {
      const prefix = (field ?? '').toLowerCase();
      return DUMMY_COLUMNS.filter((c) => c.name.toLowerCase().startsWith(prefix));
    },
    values: (async (opts: { field?: string; fields?: string[]; value: string }) => {
      if ('fields' in opts && opts.fields) {
        return [];
      }
      const field = opts.field as string;
      const pool = DUMMY_VALUES[field] ?? [];
      const prefix = opts.value.toLowerCase();
      return pool.filter((v) => v.toLowerCase().startsWith(prefix)).map((v) => ({ value: v }));
    }) as DBViewLookups['values'],
    async tables() {
      return DUMMY_TABLES.map((name) => ({ name }));
    },
  };
}

/** A decorator over the structural completion a story wants to slow down or fail. */
export type DecorateComplete = (
  base: QueryTextCompletionProvider['complete'],
) => QueryTextCompletionProvider['complete'];

/**
 * Real ClickHouse classifier wired to dummy data lookups, behind the same
 * `complete` the production adapter assembles — only the data source differs.
 */
export function createDummyAutocomplete(decorateComplete?: DecorateComplete): DBViewMetadata {
  const provider = createClickHouseAutocompletionProvider();
  const lookups = createDummyLookups();
  const baseComplete: QueryTextCompletionProvider['complete'] = (context, opts) =>
    completeSuggestions(context, lookups, { signal: opts.signal });
  const structural: QueryTextCompletionProvider = {
    classify: (sql, position) => provider.classify(sql, position),
    complete: decorateComplete ? decorateComplete(baseComplete) : baseComplete,
  };
  return {
    complete: (request) => embedAndComplete(structural, request),
    columns: lookups.columns,
    values: lookups.values,
    // No database behind the dummy: consumers fall back to the view's scalars.
    columnNames: async () => new Set(),
    checkSeries: async () => [],
    check: async () => {},
  };
}

/**
 * Frame runtime stand-in for the search-flavoured blocks. Ships a
 * single-table view ('spans') so the reducer's
 * `SELECT * FROM <table> WHERE …` wrap kicks in.
 */
export function createDummyFrameRuntime(decorateComplete?: DecorateComplete): PageRuntime {
  return createMockFrameRuntime({
    view: parameterizedViewOf({ spans: { table: 'spans', scalars: new Map() } }),
    metadata: createDummyAutocomplete(decorateComplete),
  });
}

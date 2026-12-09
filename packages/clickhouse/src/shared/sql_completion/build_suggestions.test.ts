import keyBy from 'lodash-es/keyBy.js';
import { describe, expect, it } from 'vitest';
import type { DBViewLookups } from '@noemata/frames/shared/db/db_view_metadata.ts';
import type { Suggestion, SuggestionResult } from '@noemata/db/sql_completion/completion_types.ts';
import { createClickHouseAutocompletionProvider } from './complete.ts';
import {
  applyWrap,
  completeSuggestions,
  keyOf,
  translateRange,
  type SuggestionCatalogs,
  type WrapOptions,
} from './build_suggestions.ts';

const byKey = (rows: ReadonlyArray<Suggestion>) => keyBy(rows, keyOf);

interface FakeColumns {
  [name: string]: string; // name → type
}

/**
 * Hand-rolled stand-in for the data lookups (`columns`/`values`/`tables`)
 * portion of {@link DBViewMetadata}. The real adapter roundtrips
 * ClickHouse; this version returns fixed data so the orchestration logic
 * can be tested in isolation.
 */
function fakeLookups(columns: FakeColumns, values: Record<string, string[]> = {}): DBViewLookups {
  return {
    async columns({ field }) {
      const prefix = (field ?? '').toLowerCase();
      return Object.entries(columns)
        .filter(([n]) => n.toLowerCase().startsWith(prefix))
        .map(([name, type]) => ({ name, type }));
    },
    values: (async (opts: { field?: string; fields?: string[]; value: string }) => {
      if ('fields' in opts && opts.fields) {
        return [];
      }
      const field = opts.field as string;
      const pool = values[field] ?? [];
      const prefix = opts.value.toLowerCase();
      return pool.filter((v) => v.toLowerCase().startsWith(prefix)).map((v) => ({ value: v }));
    }) as DBViewLookups['values'],
    async tables() {
      return [{ name: 'spans' }, { name: 'logs' }];
    },
  };
}

/**
 * Test convenience: drive `classify` + `completeSuggestions` over an
 * optionally-wrapped fragment, mirroring how a real `DBViewMetadata`
 * caller chains them. Returned ranges are translated back into the
 * fragment's coordinate space.
 */
function createGetSuggestions(opts: {
  db: DBViewLookups;
  wrap?: WrapOptions;
  catalogs?: SuggestionCatalogs;
  limit?: number;
}): (input: string, cursor: number, signal: AbortSignal) => Promise<SuggestionResult> {
  const provider = createClickHouseAutocompletionProvider();
  return async (input, cursor, signal) => {
    const wrap = opts.wrap;
    const wrapped = wrap
      ? applyWrap(input, cursor, wrap)
      : { sql: input, position: cursor, offset: 0 };
    const context = provider.classify(wrapped.sql, wrapped.position);
    const result = await completeSuggestions(context, opts.db, {
      signal,
      catalogs: opts.catalogs,
      limit: opts.limit,
    });
    return {
      suggestions: result.suggestions,
      range: translateRange(result.range, wrapped.offset),
    };
  };
}

const COLUMNS: FakeColumns = {
  status_code: 'UInt16',
  service_name: 'LowCardinality(String)',
  is_error: 'Bool',
  tags: 'Array(String)',
  duration: 'Nullable(Float64)',
};
const VALUES: Record<string, string[]> = {
  service_name: ['checkout', 'payments', 'web'],
  status_code: ['200', '404', '500'],
  is_error: ['true', 'false'],
  tags: ["['a','b']", "['x','y']"],
  duration: ['1.5', '2.5'],
};

const WRAP = { prefix: 'SELECT * FROM spans WHERE ' };

describe('createGetSuggestions', () => {
  it('returns columns for a fresh WHERE position, prefix-filtered', async () => {
    const get = createGetSuggestions({ db: fakeLookups(COLUMNS), wrap: WRAP });
    const result = await get('stat', 4, new AbortController().signal);
    const idx = byKey(result.suggestions);
    expect(idx['column:status_code']).toBeDefined();
    expect(idx['column:service_name']).toBeUndefined();
  });

  it('appends a trailing space to column inserts in WHERE position', async () => {
    const get = createGetSuggestions({ db: fakeLookups(COLUMNS), wrap: WRAP });
    const result = await get('status_co', 9, new AbortController().signal);
    const row = result.suggestions.find((s) => s.label === 'status_code');
    expect(row?.insertText).toBe('status_code ');
  });

  it('translates the classifier range back to user coordinates when wrapped', async () => {
    const get = createGetSuggestions({ db: fakeLookups(COLUMNS), wrap: WRAP });
    const result = await get('stat', 4, new AbortController().signal);
    // Range should point at the user's `stat` prefix (0..4), not the
    // synthesized statement's offset (26..30).
    expect(result.range).toEqual({ start: 0, end: 4 });
  });

  it('surfaces post_lhs_operator after a complete LHS column', async () => {
    const get = createGetSuggestions({ db: fakeLookups(COLUMNS), wrap: WRAP });
    const result = await get('status_code ', 12, new AbortController().signal);
    const kinds = new Set(result.suggestions.map((s) => s.kind));
    expect(kinds).toEqual(new Set(['post_lhs_operator']));
    const labels = result.suggestions.map((s) => s.label);
    expect(labels).toContain('=');
    expect(labels).toContain('IS NULL');
    // AND/OR are NOT in the post-LHS set.
    expect(labels).not.toContain('AND');
    expect(labels).not.toContain('OR');
  });

  it('surfaces post_rhs_operator after a complete RHS value at top level', async () => {
    const get = createGetSuggestions({
      db: fakeLookups(COLUMNS, VALUES),
      wrap: WRAP,
    });
    const result = await get("service_name = 'checkout' ", 26, new AbortController().signal);
    const kinds = new Set(result.suggestions.map((s) => s.kind));
    expect(kinds).toEqual(new Set(['post_rhs_operator']));
    const labels = result.suggestions.map((s) => s.label);
    expect(labels).toEqual(['AND', 'OR']);
    // Trailing space so the next token slot is ready to receive a fresh LHS.
    expect(result.suggestions[0].insertText).toBe('AND ');
  });

  it('returns value suggestions in expr_value (after =)', async () => {
    const get = createGetSuggestions({
      db: fakeLookups(COLUMNS, VALUES),
      wrap: WRAP,
    });
    // Cursor right after `=` and a space — expr_value position with
    // no in-flight string literal, so the classifier surfaces the
    // `value` kind and the orchestrator delegates to db.values.
    const result = await get('service_name = ', 15, new AbortController().signal);
    const values = result.suggestions.filter((s) => s.kind === 'value').map((s) => s.label);
    expect(values).toContain("'checkout'");
    expect(values).toContain("'web'");
  });

  it('trails value insertText with a space at parenDepth 0', async () => {
    const get = createGetSuggestions({
      db: fakeLookups(COLUMNS, VALUES),
      wrap: WRAP,
    });
    const result = await get('service_name = ', 15, new AbortController().signal);
    const row = result.suggestions.find((s) => s.label === "'checkout'");
    expect(row?.insertText).toBe("'checkout' ");
  });

  it('returns value suggestions when the cursor sits inside an open quote', async () => {
    const get = createGetSuggestions({
      db: fakeLookups(COLUMNS, VALUES),
      wrap: WRAP,
    });
    // Cursor right after the opening `'` — the classifier surfaces a
    // quoted prefix (`'`) so the editor's prefix-vs-label match lines
    // up; the orchestrator strips the leading `'` before the DB lookup.
    const result = await get("service_name = '", 16, new AbortController().signal);
    const values = result.suggestions.filter((s) => s.kind === 'value').map((s) => s.label);
    expect(values).toContain("'checkout'");
    expect(values).toContain("'web'");
  });

  it('filters values by the in-quote prefix and replaces the whole literal', async () => {
    const get = createGetSuggestions({
      db: fakeLookups(COLUMNS, VALUES),
      wrap: WRAP,
    });
    // Cursor inside a partially-typed quoted value — the DB filter
    // sees the stripped prefix and the replacement range covers the
    // whole literal so accepting a suggestion replaces both quotes.
    const result = await get("service_name = 'che", 19, new AbortController().signal);
    const values = result.suggestions.filter((s) => s.kind === 'value').map((s) => s.label);
    expect(values).toEqual(["'checkout'"]);
    expect(result.range).toEqual({ start: 15, end: 19 });
  });

  it('does NOT trail value insertText with a space inside IN (…)', async () => {
    const get = createGetSuggestions({
      db: fakeLookups(COLUMNS, VALUES),
      wrap: WRAP,
    });
    const result = await get('service_name IN (', 17, new AbortController().signal);
    const row = result.suggestions.find((s) => s.label === "'checkout'");
    expect(row?.insertText).toBe("'checkout'");
  });

  it('wraps function suggestions as `name()` with caret between parens', async () => {
    const get = createGetSuggestions({
      db: fakeLookups(COLUMNS),
      wrap: WRAP,
      catalogs: { functions: ['lower', 'upper'] },
    });
    const result = await get('lo', 2, new AbortController().signal);
    const row = result.suggestions.find((s) => s.label === 'lower');
    expect(row?.insertText).toBe('lower()');
    expect(row?.cursorOffset).toBe(6); // length of 'lower' + 1
  });

  it('honors catalogs.keywords override', async () => {
    const get = createGetSuggestions({
      db: fakeLookups(COLUMNS),
      wrap: WRAP,
      catalogs: { keywords: ['MAYBE'] },
    });
    // In post-LHS position keywords aren't surfaced; type an unknown
    // mid-word prefix so the classifier's default kinds (including
    // 'keyword') apply.
    const result = await get('MA', 2, new AbortController().signal);
    const labels = result.suggestions.filter((s) => s.kind === 'keyword').map((s) => s.label);
    expect(labels).toEqual(['MAYBE']);
  });

  it('caps total suggestions at limit', async () => {
    // 60 columns; default limit is 50.
    const cols: FakeColumns = {};
    for (let i = 0; i < 60; i++) {
      cols[`col_${String(i).padStart(2, '0')}`] = 'String';
    }
    const get = createGetSuggestions({
      db: fakeLookups(cols),
      wrap: WRAP,
      limit: 50,
    });
    const result = await get('col_', 4, new AbortController().signal);
    expect(result.suggestions.length).toBe(50);
  });

  it('de-duplicates suggestions by (kind, label)', async () => {
    // status_code appears at the column position; with overlapping
    // kinds via overrides, the dedup keeps a single row per
    // (kind, label).
    const get = createGetSuggestions({
      db: fakeLookups({ status_code: 'UInt16', status_code_dup: 'UInt16' }),
      wrap: WRAP,
      // Inject a keyword identical to a column label — but a keyword
      // kind ≠ column kind, so both are kept.
      catalogs: { keywords: ['status_code'] },
    });
    const result = await get('status_co', 9, new AbortController().signal);
    const labels = result.suggestions.map((s) => `${s.kind}:${s.label}`);
    expect(labels).toContain('column:status_code');
    // Distinct kinds: not deduped against each other.
    const counts = labels.filter((l) => l === 'column:status_code').length;
    expect(counts).toBe(1);
  });

  it('throws AbortError when the signal is aborted mid-fetch', async () => {
    let called = 0;
    const db: DBViewLookups = {
      async columns() {
        called++;
        throw new Error('should not be called after abort');
      },
      values: (async () => []) as DBViewLookups['values'],
      async tables() {
        return [];
      },
    };
    const controller = new AbortController();
    controller.abort();
    const get = createGetSuggestions({ db, wrap: WRAP });
    await expect(get('sta', 3, controller.signal)).rejects.toThrow();
    expect(called).toBe(0);
  });

  it('works without wrap when input is a complete SQL statement', async () => {
    const get = createGetSuggestions({ db: fakeLookups(COLUMNS) });
    const result = await get('SELECT * FROM spans WHERE stat', 30, new AbortController().signal);
    const idx = byKey(result.suggestions);
    expect(idx['column:status_code']).toBeDefined();
    // Range should point at `stat` (chars 26..30) in the user's input.
    expect(result.range).toEqual({ start: 26, end: 30 });
  });

  describe('value quoting (type-aware)', () => {
    it('does NOT quote numeric values when the column type is numeric', async () => {
      const get = createGetSuggestions({ db: fakeLookups(COLUMNS, VALUES), wrap: WRAP });
      const result = await get('status_code = ', 14, new AbortController().signal);
      const values = result.suggestions.filter((s) => s.kind === 'value');
      expect(values.map((s) => s.label)).toEqual(expect.arrayContaining(['200', '404', '500']));
      const row = values.find((s) => s.label === '200');
      expect(row?.insertText).toBe('200 ');
    });

    it('does NOT quote boolean values when the column type is Bool', async () => {
      const get = createGetSuggestions({ db: fakeLookups(COLUMNS, VALUES), wrap: WRAP });
      const result = await get('is_error = ', 11, new AbortController().signal);
      const values = result.suggestions.filter((s) => s.kind === 'value');
      expect(values.map((s) => s.label)).toEqual(expect.arrayContaining(['true', 'false']));
    });

    it('does NOT quote numeric values inside Nullable wrappers', async () => {
      const get = createGetSuggestions({ db: fakeLookups(COLUMNS, VALUES), wrap: WRAP });
      const result = await get('duration = ', 11, new AbortController().signal);
      const values = result.suggestions.filter((s) => s.kind === 'value').map((s) => s.label);
      expect(values).toEqual(expect.arrayContaining(['1.5', '2.5']));
    });

    it('escapes embedded single quotes in string values using SQL doubled-quote convention', async () => {
      const get = createGetSuggestions({
        db: fakeLookups({ name: 'String' }, { name: ["O'Brien", "it's a test"] }),
        wrap: WRAP,
      });
      const result = await get('name = ', 7, new AbortController().signal);
      const labels = result.suggestions.filter((s) => s.kind === 'value').map((s) => s.label);
      expect(labels).toContain("'O''Brien'");
      expect(labels).toContain("'it''s a test'");
    });

    it('escapes embedded backslashes in string values', async () => {
      const get = createGetSuggestions({
        db: fakeLookups({ path: 'String' }, { path: ['C:\\Users\\admin'] }),
        wrap: WRAP,
      });
      const result = await get('path = ', 7, new AbortController().signal);
      const labels = result.suggestions.filter((s) => s.kind === 'value').map((s) => s.label);
      expect(labels).toContain("'C:\\\\Users\\\\admin'");
    });

    it('skips value suggestions entirely for Array columns', async () => {
      const get = createGetSuggestions({ db: fakeLookups(COLUMNS, VALUES), wrap: WRAP });
      const result = await get('tags = ', 7, new AbortController().signal);
      const values = result.suggestions.filter((s) => s.kind === 'value');
      expect(values).toEqual([]);
    });

    it('quotes (with escaping) when the column type is unknown — safe default', async () => {
      const get = createGetSuggestions({
        // Field referenced isn't in COLUMNS — type lookup yields undefined.
        db: fakeLookups(COLUMNS, { unknown_field: ["O'Brien"] }),
        wrap: WRAP,
      });
      const result = await get('unknown_field = ', 16, new AbortController().signal);
      const labels = result.suggestions.filter((s) => s.kind === 'value').map((s) => s.label);
      expect(labels).toContain("'O''Brien'");
    });
  });

  describe('case-insensitive prefix filtering', () => {
    it('matches columns case-insensitively against the typed prefix', async () => {
      const get = createGetSuggestions({
        db: fakeLookups({ ServiceName: 'String', StatusCode: 'UInt16' }),
        wrap: WRAP,
      });
      const result = await get('ser', 3, new AbortController().signal);
      const labels = result.suggestions.filter((s) => s.kind === 'column').map((s) => s.label);
      expect(labels).toContain('ServiceName');
    });
  });

  describe('classifier-driven completion sources', () => {
    it('forwards in-scope table names to db.columns', async () => {
      const recorded: Array<string[] | undefined> = [];
      const db: DBViewLookups = {
        async columns({ field, tables }) {
          recorded.push(tables);
          return Object.entries(COLUMNS)
            .filter(([n]) => n.toLowerCase().startsWith((field ?? '').toLowerCase()))
            .map(([name, type]) => ({ name, type }));
        },
        values: (async () => []) as DBViewLookups['values'],
        async tables() {
          return [{ name: 'spans' }, { name: 'logs' }];
        },
      };
      const get = createGetSuggestions({ db, wrap: WRAP });
      await get('stat', 4, new AbortController().signal);
      // Wrap synthesizes `SELECT * FROM spans WHERE …` — only `spans`
      // is in scope, so the orchestrator must constrain the columns call.
      expect(recorded.some((t) => t?.includes('spans'))).toBe(true);
      expect(recorded.every((t) => !t || !t.includes('logs'))).toBe(true);
    });

    it('uses the classifier scope.ctes for the `cte` completion kind', async () => {
      const tablesCalled = { count: 0 };
      const db: DBViewLookups = {
        async columns() {
          return [];
        },
        values: (async () => []) as DBViewLookups['values'],
        async tables() {
          tablesCalled.count++;
          return [{ name: 'spans' }];
        },
      };
      const get = createGetSuggestions({ db });
      // Cursor in FROM position inside a WITH clause — classifier
      // reports `cte` among the suggestion kinds and `scope.ctes`
      // contains the in-query CTE name.
      const result = await get(
        'WITH cte_a AS (SELECT 1) SELECT * FROM ',
        39,
        new AbortController().signal,
      );
      const cteLabels = result.suggestions.filter((s) => s.kind === 'cte').map((s) => s.label);
      expect(cteLabels).toContain('cte_a');
    });
  });

  describe('async catalog sources (system.completions integration)', () => {
    it('resolves data_type entries from an async catalog source', async () => {
      const get = createGetSuggestions({
        db: fakeLookups(COLUMNS),
        catalogs: {
          dataTypes: async () => ['UInt8', 'UInt16', 'String', 'DateTime'],
        },
      });
      // Cursor after CAST(x AS — section is cast_type, which suggests data_type only.
      const result = await get('SELECT CAST(1 AS U', 18, new AbortController().signal);
      const labels = result.suggestions.filter((s) => s.kind === 'data_type').map((s) => s.label);
      expect(labels).toContain('UInt8');
      expect(labels).toContain('UInt16');
      // Static prefix-filter trims to entries starting with `u` (case-insensitive).
      expect(labels).not.toContain('String');
    });

    it('resolves engine entries from an async catalog source', async () => {
      const get = createGetSuggestions({
        db: fakeLookups(COLUMNS),
        catalogs: {
          engines: async () => ['MergeTree', 'ReplicatedMergeTree', 'Memory', 'Distributed'],
        },
      });
      // After `ENGINE = Me` — prefix `Me` filters the catalog.
      const result = await get(
        'CREATE TABLE t (a UInt8) ENGINE = Me',
        36,
        new AbortController().signal,
      );
      const labels = result.suggestions.filter((s) => s.kind === 'engine').map((s) => s.label);
      expect(labels).toEqual(expect.arrayContaining(['MergeTree', 'Memory']));
      expect(labels).not.toContain('Distributed');
    });

    it('resolves setting entries from an async catalog source', async () => {
      const get = createGetSuggestions({
        db: fakeLookups(COLUMNS),
        wrap: { prefix: 'SELECT 1 SETTINGS ' },
        catalogs: {
          settings: async () => [
            'max_memory_usage',
            'max_threads',
            'merge_tree_max_rows_to_use_cache',
          ],
        },
      });
      const result = await get('max_', 4, new AbortController().signal);
      const labels = result.suggestions.filter((s) => s.kind === 'setting').map((s) => s.label);
      expect(labels).toEqual(expect.arrayContaining(['max_memory_usage', 'max_threads']));
      expect(labels).not.toContain('merge_tree_max_rows_to_use_cache');
    });

    it('accepts a static array as a catalog source (parity with sync catalogs)', async () => {
      const get = createGetSuggestions({
        db: fakeLookups(COLUMNS),
        catalogs: {
          dataTypes: ['UInt8', 'UInt16'],
        },
      });
      const result = await get('SELECT CAST(1 AS ', 17, new AbortController().signal);
      const labels = result.suggestions.filter((s) => s.kind === 'data_type').map((s) => s.label);
      expect(labels).toEqual(['UInt8', 'UInt16']);
    });

    it('passes the abort signal through to async catalog sources', async () => {
      const seen: AbortSignal[] = [];
      const get = createGetSuggestions({
        db: fakeLookups(COLUMNS),
        catalogs: {
          dataTypes: async (signal) => {
            seen.push(signal);
            return ['UInt8'];
          },
        },
      });
      const controller = new AbortController();
      await get('SELECT CAST(1 AS U', 18, controller.signal);
      expect(seen[0]).toBe(controller.signal);
    });

    it('returns no entries when the async catalog throws (falls back to empty)', async () => {
      const get = createGetSuggestions({
        db: fakeLookups(COLUMNS),
        catalogs: {
          dataTypes: async () => {
            throw new Error('catalog unavailable');
          },
        },
      });
      const result = await get('SELECT CAST(1 AS ', 17, new AbortController().signal);
      const labels = result.suggestions.filter((s) => s.kind === 'data_type').map((s) => s.label);
      expect(labels).toEqual([]);
    });
  });
});

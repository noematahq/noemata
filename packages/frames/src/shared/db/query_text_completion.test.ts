import { describe, expect, test } from 'vitest';
import type { Suggestion, SuggestionResult } from '@noemata/db/sql_completion/completion_types.ts';
import {
  embedAndComplete,
  nearestQueryTable,
  type QueryTextCompletionProvider,
} from './query_text_completion.ts';

/** A provider whose `complete` returns a fixed mixed-kind suggestion list. */
function autocompleteReturning(suggestions: Suggestion[]): QueryTextCompletionProvider {
  const result: SuggestionResult = { suggestions, range: { start: 0, end: 0 } };
  return {
    classify: () => ({
      suggest: [],
      prefix: '',
      range: { start: 0, end: 0 },
      scope: { tables: [], ctes: [] },
      debug: { section: 'expr', parenDepth: 0, tokenizerFailed: false },
    }),
    complete: async () => result,
  };
}

/** A provider that records the SQL + position it is asked to classify. */
function autocompleteCapturingClassify(capture: {
  sql?: string;
  position?: number;
}): QueryTextCompletionProvider {
  return {
    classify: (sql, position) => {
      capture.sql = sql;
      capture.position = position;
      return {
        suggest: [],
        prefix: '',
        range: { start: position, end: position },
        scope: { tables: [], ctes: [] },
        debug: { section: 'where', parenDepth: 0, tokenizerFailed: false },
      };
    },
    complete: async () => ({ suggestions: [], range: { start: 0, end: 0 } }),
  };
}

describe('nearestQueryTable', () => {
  test("returns a block's top-level string `from`", () => {
    const waterfall = { '@block/waterfall': { from: 'spans', x1: 'min(Start)' } };
    expect(nearestQueryTable(waterfall, ['@block/waterfall', 'x1'])).toBe('spans');
  });

  test('returns the nearest enclosing `from` for a nested @expr/query', () => {
    const stat = {
      '@block/stat': {
        from: 'spans', // outer, shadowed by the nearer query `from`
        value: { '@expr/query': { from: 'otel_logs', select: [{ as: { LogCount: 'count()' } }] } },
      },
    };
    expect(
      nearestQueryTable(stat, ['@block/stat', 'value', '@expr/query', 'select', 0, 'LogCount']),
    ).toBe('otel_logs');
  });

  test('returns undefined when no ancestor sets a string `from`', () => {
    const block = { '@block/stat': { value: { '@expr/query': { from: { '@expr/literal': 1 } } } } };
    expect(nearestQueryTable(block, ['@block/stat', 'value', '@expr/query', 'select'])).toBe(
      undefined,
    );
  });
});

describe('embedAndComplete kind shaping', () => {
  const mixed: Suggestion[] = [
    { label: 'ServiceName', insertText: 'ServiceName', kind: 'column' },
    { label: 'count', insertText: 'count()', kind: 'aggregate' },
    { label: 'toUnixTimestamp', insertText: 'toUnixTimestamp()', kind: 'function' },
  ];

  test('`column` kind keeps only column suggestions', async () => {
    const result = await embedAndComplete(autocompleteReturning(mixed), {
      kind: 'column',
      input: '',
      cursor: 0,
      tables: ['spans'],
      signal: new AbortController().signal,
    });
    expect(result.suggestions.map((s) => s.label)).toEqual(['ServiceName']);
  });

  test('a `where` predicate over multiple tables embeds a multi-table FROM', async () => {
    const capture: { sql?: string; position?: number } = {};
    await embedAndComplete(autocompleteCapturingClassify(capture), {
      kind: 'where',
      input: 'ServiceName = ',
      cursor: 'ServiceName = '.length,
      tables: ['otel_traces', 'otel_logs'],
      signal: new AbortController().signal,
    });
    // Both tables land in the synthetic FROM so the classifier scopes the
    // predicate to all of them (column/value lookups union across them).
    expect(capture.sql).toBe('SELECT * FROM otel_traces, otel_logs WHERE ServiceName = ');
    expect(capture.position).toBe(
      'SELECT * FROM otel_traces, otel_logs WHERE '.length + 'ServiceName = '.length,
    );
  });

  test('a non-identifier table name is quoted in the embedded FROM', async () => {
    const capture: { sql?: string; position?: number } = {};
    await embedAndComplete(autocompleteCapturingClassify(capture), {
      kind: 'where',
      input: 'x = 1',
      cursor: 0,
      tables: ['weird-name'],
      signal: new AbortController().signal,
    });
    expect(capture.sql).toBe('SELECT * FROM "weird-name" WHERE x = 1');
  });

  test('`scalar` kind keeps columns, functions, and aggregates', async () => {
    const result = await embedAndComplete(autocompleteReturning(mixed), {
      kind: 'scalar',
      input: '',
      cursor: 0,
      tables: ['spans'],
      signal: new AbortController().signal,
    });
    expect(result.suggestions.map((s) => s.label)).toEqual([
      'ServiceName',
      'count',
      'toUnixTimestamp',
    ]);
  });
});

test('completes a whole statement without adding an SQL embedding', async ({ onTestFinished }) => {
  const lifecycle = new AbortController();
  onTestFinished(() => lifecycle.abort());
  const capture: { sql?: string; position?: number } = {};
  await embedAndComplete(autocompleteCapturingClassify(capture), {
    kind: 'statement',
    input: 'SELECT * FROM spans',
    cursor: 14,
    tables: ['other'],
    signal: lifecycle.signal,
  });
  expect(capture).toEqual({ sql: 'SELECT * FROM spans', position: 14 });
});

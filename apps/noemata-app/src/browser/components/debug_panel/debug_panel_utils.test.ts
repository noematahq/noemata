import { describe, expect, it } from 'vitest';
import type { RunInspectable, RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import {
  findInspectable,
  flattenInspectables,
  querySourceLabel,
  totalQueryDurationMs,
} from '@noemata/frames/shared/debug/run_telemetry_utils.ts';
import { clipLines, formatSqlForDisplay } from './debug_panel_utils.ts';

function query(id: string, start: number, end: number, sql = 'SELECT 1'): RunQuery {
  return { id, owner: { id: 'panel' }, sourceSQL: sql, compiledSQL: sql, start, end, status: 'ok' };
}

function node(id: string, children: RunInspectable[] = []): RunInspectable {
  return { id, queries: [], errors: [], children };
}

const TREE: RunInspectable[] = [node('a', [node('a/b', [node('a/b/c')]), node('a/d')]), node('e')];

describe('findInspectable', () => {
  it('finds nodes at any depth', () => {
    expect(findInspectable(TREE, 'a/b/c')?.id).toBe('a/b/c');
    expect(findInspectable(TREE, 'e')?.id).toBe('e');
    expect(findInspectable(TREE, 'missing')).toBeUndefined();
  });
});

describe('flattenInspectables', () => {
  it('flattens in tree order', () => {
    expect(flattenInspectables(TREE).map((n) => n.id)).toEqual(['a', 'a/b', 'a/b/c', 'a/d', 'e']);
  });
});

describe('querySourceLabel', () => {
  it('uses the first non-empty SQL line', () => {
    expect(querySourceLabel(query('q', 0, 1, '\n  SELECT x\nFROM t'))).toBe('SELECT x');
  });

  it('prefers the semantic SQL when present', () => {
    const q: RunQuery = {
      id: 'q',
      owner: { id: 'panel' },
      sourceSQL: 'SELECT a FROM {table}',
      semanticSQL: 'SELECT a FROM traces',
      compiledSQL: 'SELECT a FROM otel_traces',
      start: 0,
      end: 1,
      status: 'ok',
    };
    expect(querySourceLabel(q)).toBe('SELECT a FROM traces');
  });

  it('falls back to the id when no SQL is available', () => {
    const empty: RunQuery = {
      id: 'empty-query',
      owner: { id: 'panel' },
      sourceSQL: '',
      compiledSQL: '',
      start: 0,
      end: 1,
      status: 'ok',
    };
    expect(querySourceLabel(empty)).toBe('empty-query');
  });
});

describe('totalQueryDurationMs', () => {
  it('sums execution durations', () => {
    expect(totalQueryDurationMs([query('a', 0, 40), query('b', 100, 160)])).toBe(100);
    expect(totalQueryDurationMs([])).toBe(0);
  });
});

describe('clipLines', () => {
  it('returns short code unchanged and clips long code with an ellipsis line', () => {
    expect(clipLines('a\nb', 3)).toBe('a\nb');
    expect(clipLines('a\nb\nc\nd', 2)).toBe('a\nb\n…');
  });
});

describe('formatSqlForDisplay', () => {
  it('pretty-prints a statement across lines', () => {
    expect(formatSqlForDisplay('SELECT a FROM t WHERE x = 1')).toContain('\n');
  });

  it('returns unparseable text unchanged rather than erroring', () => {
    // The formatter is very lenient — `not sql at all` parses (as `NOT sql AS
    // at`), so the fixture must be a shape it actually rejects.
    expect(formatSqlForDisplay('SELECT ((((')).toBe('SELECT ((((');
  });
});

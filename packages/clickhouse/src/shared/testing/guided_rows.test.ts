import { describe, expect, it } from 'vitest';
import type { GuidedRow } from './guided_rows.ts';
import { GuidedRows } from './guided_rows.ts';

const COLUMNS = new Map([
  ['ServiceName', 'LowCardinality(String)'],
  ['SpanKind', 'LowCardinality(String)'],
  ['MetricName', 'String'],
  ['Duration', 'UInt64'],
  ['SpanAttributes', 'Map(LowCardinality(String), String)'],
  ['LogAttributes', 'Map(LowCardinality(String), String)'],
]);

function generator(): GuidedRows {
  let seed = 7;
  return new GuidedRows(COLUMNS, new Map([['Kind', "SpanAttributes['kind']"]]), () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  });
}

function guided(sql: string, predicate: boolean, count = 20): GuidedRow[] {
  const rows = generator();
  rows.add(sql, predicate);
  return rows.guided(count, count);
}

const attribute = (row: GuidedRow, column: string, key: string): string | undefined =>
  (row[column] as Record<string, string> | undefined)?.[key];

describe('GuidedRows', () => {
  it('satisfies predicates with nested AND and OR conditions', () => {
    const rows = guided(
      "ServiceName = 'claude-code' AND (SpanKind = 'Server' OR SpanKind IN ('Consumer', 'SPAN_KIND_CONSUMER'))",
      true,
    );
    expect(new Set(rows.map((row) => row.ServiceName))).toEqual(new Set(['claude-code']));
    expect(
      new Set(rows.map((row) => row.SpanKind)).isSubsetOf(
        new Set(['Server', 'Consumer', 'SPAN_KIND_CONSUMER']),
      ),
    ).toBe(true);
  });

  it('sets Bool columns that a predicate reads as conditions', () => {
    let seed = 42;
    const rows = new GuidedRows(
      new Map([
        ['MetricName', 'String'],
        ['IsMonotonic', 'Bool'],
        ['IsDelta', 'Bool'],
      ]),
      new Map(),
      () => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        return seed / 2_147_483_648;
      },
    );
    rows.add("startsWith(MetricName, 'Profile_') AND IsMonotonic AND NOT IsDelta", true);
    expect(
      new Set(
        rows
          .guided(20, 0)
          .map((row) =>
            [String(row.MetricName).startsWith('Profile_'), row.IsMonotonic, row.IsDelta].join(),
          ),
      ),
    ).toEqual(new Set(['true,true,false']));
  });

  it('generates map keys, JSON values, pattern matches, and comparison values', () => {
    const map = guided(
      "mapContains(SpanAttributes, 'db.system') AND SpanAttributes['db.system'] != ''",
      true,
    );
    expect(map.every((row) => (attribute(row, 'SpanAttributes', 'db.system') ?? '') !== '')).toBe(
      true,
    );
    const like = guided(
      "MetricName LIKE 'kafka.%' AND MetricName NOT LIKE 'kafka.consumer.%'",
      true,
    );
    expect(
      like.every((row) => {
        const name = String(row.MetricName);
        return name.startsWith('kafka.') && !name.startsWith('kafka.consumer.');
      }),
    ).toBe(true);
    const json = guided(
      "JSONExtractString(LogAttributes['payload'], 'info', 'source') = 'subagent'",
      false,
      40,
    );
    expect(
      json.some(
        (row) => attribute(row, 'LogAttributes', 'payload') === '{"info":{"source":"subagent"}}',
      ),
    ).toBe(true);
    const number = guided(
      "toInt64OrNull(SpanAttributes['tools_count']) > 5 AND Duration >= 100",
      false,
      40,
    );
    const counts = new Set(number.map((row) => attribute(row, 'SpanAttributes', 'tools_count')));
    expect([counts.has('6'), counts.has('5')]).toEqual([true, true]);
    expect(new Set(number.map((row) => row.Duration)).has(100)).toBe(true);
    const materialized = guided("Kind = 'internal'", true);
    expect(
      materialized.every((row) => attribute(row, 'SpanAttributes', 'kind') === 'internal'),
    ).toBe(true);
  });

  it('generates values for map keys read without a comparison', () => {
    const rows = generator();
    rows.add("toInt64OrNull(LogAttributes['prompt_length'])", false);
    const values = Array.from({ length: 40 }, () => rows.row()).map((row) =>
      attribute(row, 'LogAttributes', 'prompt_length'),
    );
    expect(values.filter((value) => value !== undefined).length).toBeGreaterThan(10);
  });

  it('generates values that a number conversion parses, or fails to parse, for a NULL check', () => {
    const parsed = (sql: string) =>
      guided(sql, true).map((row) => /^\d+$/.test(attribute(row, 'SpanAttributes', 'b') ?? ''));
    expect(new Set(parsed("toUInt64OrNull(SpanAttributes['b']) IS NOT NULL"))).toEqual(
      new Set([true]),
    );
    expect(new Set(parsed("toUInt64OrNull(SpanAttributes['b']) IS NULL"))).toEqual(
      new Set([false]),
    );
  });

  it('reads `coalesce(condition, false)` as the condition', () => {
    const rows = guided(
      "NOT coalesce(SpanAttributes['status'] = 'error' OR SpanAttributes['code'] = '5', false)",
      true,
    );
    expect(
      rows.filter(
        (row) =>
          attribute(row, 'SpanAttributes', 'status') === 'error' ||
          attribute(row, 'SpanAttributes', 'code') === '5',
      ),
    ).toEqual([]);
  });

  it('generates array elements for targets an array lambda compares with its parameter', () => {
    const rows = guided(
      "arrayExists(f -> SpanAttributes['frame'] = f OR startsWith(SpanAttributes['frame'], concat(f, '/')), array('@a', '@b/c'))",
      true,
      40,
    );
    const matching = rows.filter((row) =>
      ['@a', '@b/c'].includes(attribute(row, 'SpanAttributes', 'frame') ?? ''),
    );
    expect(matching.length).toBeGreaterThanOrEqual(10);
  });

  it('generates values for escaped patterns, regular expressions, and split lists', () => {
    const values = (sql: string, column: string, key: string) => {
      const rows = generator();
      rows.add(sql, false);
      return new Set(
        [...Array.from({ length: 60 }, () => rows.row()), ...rows.guided(0, 20)].map((row) =>
          attribute(row, column, key),
        ),
      );
    };
    expect(
      values("SpanAttributes['tool_name'] LIKE 'mcp\\\\_\\\\_%'", 'SpanAttributes', 'tool_name'),
    ).toContain('mcp__x');
    expect(
      values("extract(LogAttributes['cwd'], '/worktrees/([^/]+)')", 'LogAttributes', 'cwd'),
    ).toContain('/worktrees/x');
    expect(
      values(
        "splitByChar('#', LogAttributes['name'])[-1] IN ('latency', 'errors')",
        'LogAttributes',
        'name',
      ),
    ).toContain('latency');
  });
});

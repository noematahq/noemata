import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import type { DefinitionName, DefinitionScope } from '@noemata/sql/compile/expand_definitions.ts';
import { DefinitionExpander } from '@noemata/sql/compile/expand_definitions.ts';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from './dialect.ts';

const key = (sql: string) =>
  structuralKey(
    clickhouseDialect.canonicalExpression(
      clickhouseDialect.parseExpressionOrThrow(q.uncached, sql),
    ),
  );

describe('ClickHouse definition keys', () => {
  it.each([
    ["equals(StatusCode, 'Error')", "StatusCode = 'Error'"],
    ["'Error' = StatusCode", "StatusCode = 'Error'"],
    ['a != b', 'b != a'],
    ['a * b', 'b * a'],
    ['a AND (b AND c)', '(c AND a) AND b'],
    ['a OR b OR c', 'c OR (b OR a)'],
    ["countIf(StatusCode = 'Error')", "count() FILTER (WHERE 'Error' = StatusCode)"],
    ['if(a, 1, 0)', 'multiIf(a, 1, 0)'],
    ['ifNull(a, b)', 'coalesce(a, b)'],
    ['quantile(0.95)(Duration)', 'quantile(0.95)( Duration )'],
    ['1 + x', 'x + 1'],
    ['-1 + x', 'x + -1'],
  ])('%s and %s share a definition key', (a, b) => {
    expect(key(a)).toBe(key(b));
  });

  it.each([
    ['a AND b', 'a OR b'],
    ['x - 1', '1 - x'],
    ['x < 1', '1 > x'],
    ['a AND a', 'a'],
    ['toUInt8(x)', 'x'],
    ['x IN (1, 2)', 'x NOT IN (1, 2)'],
    // A tuple-valued `x` compares against the list as one tuple.
    ['x IN (2, 1)', 'x IN (1, 2)'],
    // Adding intervals produces a tuple whose elements follow operand order.
    ['a + b', 'b + a'],
    ['INTERVAL 1 DAY + INTERVAL 1 MONTH', 'INTERVAL 1 MONTH + INTERVAL 1 DAY'],
    // These operands produce different results when swapped.
    ['a <=> b', 'b <=> a'],
    ['a IS DISTINCT FROM b', 'b IS DISTINCT FROM a'],
  ])('%s and %s keep distinct definition keys', (a, b) => {
    expect(key(a)).not.toBe(key(b));
  });
});

describe('definition expansion', () => {
  const scalars: Record<string, string> = {
    IsError: "StatusCode = 'Error'",
    ServiceName: 'lower(ServiceName)',
    Failed: 'IsError AND ServiceName != ServiceName',
    A: 'B + 1',
    B: 'A * 2',
    Lambda: 'arrayMap(x -> x + 1, Values)',
    OverScalar: 'arrayMap(x -> x + IsError, Values)',
    Shadowed: 'arrayMap(IsError -> IsError + 1, Values)',
    LatencyMs: 'Duration / 1000',
  };
  const scope: DefinitionScope = new Map([
    ['_time_start', { kept: {} }],
    ...Object.entries(scalars).map(([name, sql]): [string, DefinitionName] => [
      name,
      { body: clickhouseDialect.parseExpressionOrThrow(q.uncached, sql) },
    ]),
  ]);
  const expand = (sql: string) => {
    const expanded = new DefinitionExpander(scope, clickhouseDialect, {
      parameters: 'refuse',
      build: testInterning.cached,
    }).expand(clickhouseDialect.parseExpressionOrThrow(q.uncached, sql));
    return 'refused' in expanded ? expanded : clickhouseDialect.render(expanded.expression).sql;
  };

  it('replaces scalars by their bodies, reading a shadowed column inside its own body', () => {
    expect({
      IsError: expand('IsError'),
      Failed: expand('Failed'),
      Kept: expand('_time_start < 1 AND IsError'),
      Lambda: expand('Lambda'),
      Parametric: expand('quantileDDState(0.01)(LatencyMs)'),
    }).toEqual({
      IsError: "StatusCode = 'Error'",
      Failed: "StatusCode = 'Error' AND lower(ServiceName) != lower(ServiceName)",
      Kept: "_time_start < 1 AND StatusCode = 'Error'",
      Lambda: 'arrayMap(x -> x + 1, Values)',
      Parametric: 'quantileDDState(0.01)(Duration / 1000)',
    });
  });

  it('applies parameter policy to shadowed names in scalar bodies', () => {
    const expander = (parameters: 'keep' | 'refuse') =>
      new DefinitionExpander(scope, clickhouseDialect, { parameters, build: testInterning.cached });
    const render = (expanded: ReturnType<DefinitionExpander['expand']>) =>
      'refused' in expanded ? expanded : clickhouseDialect.render(expanded.expression).sql;
    expect({
      self: render(
        expander('refuse').expand(
          clickhouseDialect.parseExpressionOrThrow(q.uncached, 'lower(ServiceName)'),
          {
            self: 'ServiceName',
          },
        ),
      ),
      parameter: render(
        expander('keep').expand(
          clickhouseDialect.parseExpressionOrThrow(q.uncached, 'IsError AND x = {p:String}'),
        ),
      ),
      subquery: render(
        expander('keep').expand(
          clickhouseDialect.parseExpressionOrThrow(
            q.uncached,
            'IsError AND x IN (SELECT x FROM t)',
          ),
        ),
      ),
    }).toEqual({
      self: 'lower(ServiceName)',
      parameter: "StatusCode = 'Error' AND x = {p:String}",
      subquery: { refused: 'definition contains a subquery' },
    });
  });

  it('refuses scalar cycles, bound parameters, and opaque SQL with scalar references', () => {
    expect({
      cycle: expand('A'),
      parameter: expand('x = {p:String}'),
      opaque: expand('Shadowed'),
      lambda: expand('OverScalar'),
    }).toEqual({
      cycle: { refused: 'scalar cycle: A → B → A' },
      parameter: { refused: 'definition contains a bound parameter' },
      opaque: {
        refused: 'cannot expand scalar IsError inside opaque SQL: IsError -> IsError + 1',
      },
      lambda: {
        refused: 'cannot expand scalar IsError inside opaque SQL: x -> x + IsError',
      },
    });
  });

  it('resolves select aliases and preserves shadowed names inside their expressions', () => {
    const aliases = new Map(
      Object.entries({
        ServiceName: 'upper(ServiceName)',
        Label: "concat(ServiceName, ':', LatencyMs)",
        a: 'b + 1',
        b: 'a + 1',
      }).map(([name, sql]) => [name, clickhouseDialect.parseExpressionOrThrow(q.uncached, sql)]),
    );
    const expander = new DefinitionExpander(scope, clickhouseDialect, {
      parameters: 'keep',
      build: testInterning.cached,
    });
    const expanded = (sql: string, alias?: string) => {
      const result = expander.expand(clickhouseDialect.parseExpressionOrThrow(q.uncached, sql), {
        aliases,
        ...(alias === undefined ? {} : { alias }),
      });
      return 'refused' in result ? result : clickhouseDialect.render(result.expression).sql;
    };
    expect({
      own: expanded('upper(ServiceName)', 'ServiceName'),
      other: expanded('Label'),
      nested: expanded("concat(ServiceName, ':', LatencyMs)", 'Label'),
      cycle: expanded('a'),
      insideScalar: expanded('Failed'),
    }).toEqual({
      own: 'upper(lower(ServiceName))',
      other: "concat(upper(lower(ServiceName)), ':', Duration / 1000)",
      nested: "concat(upper(lower(ServiceName)), ':', Duration / 1000)",
      cycle: { refused: 'select alias cycle: a → b → a' },
      // A scalar's body is evaluated on the table, where no select alias is visible.
      insideScalar: "StatusCode = 'Error' AND lower(ServiceName) != lower(ServiceName)",
    });
  });

  it('resolves table-qualified paths to physical columns', () => {
    const columns: DefinitionScope = new Map([
      ...[...scope].map(([name, resolved]): [string, DefinitionName] => [
        name,
        'body' in resolved ? { ...resolved, column: true } : resolved,
      ]),
      ['Requests', { body: clickhouseDialect.parseExpressionOrThrow(q.uncached, 'count()') }],
    ]);
    const expanded = (sql: string, table?: string) => {
      const result = new DefinitionExpander(columns, clickhouseDialect, {
        parameters: 'keep',
        ...(table === undefined ? {} : { table }),
        build: testInterning.cached,
      }).expand(clickhouseDialect.parseExpressionOrThrow(q.uncached, sql));
      return 'refused' in result ? result : clickhouseDialect.render(result.expression).sql;
    };
    expect({
      scalar: expanded('spans.IsError', 'spans'),
      column: expanded('spans.Duration', 'spans'),
      nested: expanded('spans.Events.Name', 'spans'),
      // An aggregate is no column of the table: the path reads a physical column.
      aggregate: expanded('spans.Requests', 'spans'),
      otherTable: expanded('logs.IsError', 'spans'),
      unqualified: expanded('spans.IsError'),
    }).toEqual({
      scalar: "StatusCode = 'Error'",
      column: 'Duration',
      nested: 'Events.Name',
      aggregate: 'Requests',
      otherTable: 'logs.IsError',
      unqualified: 'spans.IsError',
    });
  });

  it('keeps conversion functions when operands change', () => {
    const expander = new DefinitionExpander(scope, clickhouseDialect, {
      parameters: {
        inline: (leaf) => {
          if (leaf.kind === 'param') {
            return q.uncached.literal({ string: { value: String(leaf.body.value) } });
          }
          return leaf.kind === 'placeholder' && leaf.body.name === 'p'
            ? clickhouseDialect.parseExpressionOrThrow(q.uncached, "'a'")
            : undefined;
        },
      },
      build: testInterning.cached,
    });
    const expanded = (sql: string) => {
      const result = expander.expand(clickhouseDialect.parseExpressionOrThrow(q.uncached, sql));
      return 'refused' in result ? result : clickhouseDialect.render(result.expression).sql;
    };
    expect({
      // `CAST(NULL AS String)` fails where `toString(NULL)` returns NULL.
      cast: expanded('toString(LatencyMs)'),
      written: expanded('CAST(LatencyMs AS String)'),
      nested: expanded('toUInt32(countIf(IsError AND toString(LatencyMs) = {p:String}))'),
      conditional: expanded("multiIf(IsError, 'error', LatencyMs > 1, 'slow', 'ok')"),
      function: expanded("equals(ServiceName, 'a')"),
      unbound: expanded('toString({q:String})'),
      valued: (() => {
        const result = expander.expand(
          clickhouseDialect.parseExpressionOrThrow(
            q.uncached,
            'toString(LatencyMs) = toString({v:String})',
            {
              v: 'b',
            },
          ),
        );
        return 'refused' in result ? result : clickhouseDialect.render(result.expression).sql;
      })(),
    }).toEqual({
      cast: 'toString(Duration / 1000)',
      written: 'CAST(Duration / 1000 AS String)',
      nested: "toUInt32(countIf(StatusCode = 'Error' AND toString(Duration / 1000) = 'a'))",
      // A `native` spelling is dropped for the equivalent IR shape.
      conditional:
        "CASE WHEN StatusCode = 'Error' THEN 'error' WHEN Duration / 1000 > 1 THEN 'slow' ELSE 'ok' END",
      function: "lower(ServiceName) = 'a'",
      unbound: { refused: 'the definition reads a placeholder the view binds no value for' },
      valued: "toString(Duration / 1000) = toString('b')",
    });
  });

  it('returns unchanged expressions that read no scalar', () => {
    const expander = new DefinitionExpander(scope, clickhouseDialect, {
      parameters: 'keep',
      build: testInterning.cached,
    });
    const node = clickhouseDialect.parseExpressionOrThrow(
      q.uncached,
      "toString(Duration) = 'a' AND x IN (1, 2)",
    );
    const result = expander.expand(node);
    expect('refused' in result ? result : result.expression).toBe(node);
  });

  it('expands macros and refuses window functions', () => {
    const expanded = (node: Parameters<DefinitionExpander['expand']>[0]) => {
      const result = new DefinitionExpander(scope, clickhouseDialect, {
        parameters: 'keep',
        build: testInterning.cached,
      }).expand(node);
      return 'refused' in result ? result : clickhouseDialect.render(result.expression).sql;
    };
    expect({
      macros: Object.fromEntries(
        Object.entries({
          timerange: q.uncached.timerange(
            q.uncached.ident('LatencyMs'),
            q.uncached.number(0),
            q.uncached.number(60_000),
          ),
          timestamp: q.uncached.timestamp(q.uncached.ident('LatencyMs'), q.uncached.string('UTC')),
          time_interval: q.uncached.timeInterval(q.uncached.number(60_000)),
          time_bucket: q.uncached.timeBucket(
            q.uncached.ident('LatencyMs'),
            q.uncached.interval(1, 'minute'),
            q.uncached.string('UTC'),
          ),
          epoch_millis: q.uncached.epochMillis(q.uncached.ident('LatencyMs')),
          from_epoch_millis: q.uncached.fromEpochMillis(q.uncached.ident('LatencyMs')),
          iso_timestamp: q.uncached.isoTimestamp(q.uncached.ident('LatencyMs')),
          sha256_hex: q.uncached.sha256Hex(q.uncached.ident('LatencyMs')),
          encode_route_segment: q.uncached.encodeRouteSegment(q.uncached.ident('LatencyMs')),
          list: q.uncached.list([q.uncached.ident('LatencyMs'), q.uncached.string('a')]),
          list_concat: q.uncached.listConcat([
            q.uncached.list([q.uncached.ident('LatencyMs')]),
            q.uncached.list([q.uncached.string('a')]),
          ]),
          list_slice: q.uncached.listSlice(q.uncached.list([q.uncached.ident('LatencyMs')]), 1),
        }).map(([name, node]) => [name, expanded(node)]),
      ),
      window: expanded(
        clickhouseDialect.parseExpressionOrThrow(
          q.uncached,
          'sum(LatencyMs) OVER (PARTITION BY IsError)',
        ),
      ),
    }).toEqual({
      macros: {
        timerange:
          'Duration / 1000 >= fromUnixTimestamp64Milli(0) AND Duration / 1000 < fromUnixTimestamp64Milli(60000)',
        timestamp: "toDateTime64(Duration / 1000, 3, 'UTC')",
        time_interval: '60000',
        encode_route_segment:
          "replaceAll(replaceAll(replaceAll(replaceAll(replaceAll(replaceAll(encodeURLComponent(Duration / 1000), '%21', '!'), '%27', '\\''), '%28', '('), '%29', ')'), '%2A', '*'), '%40', '@')",
        time_bucket:
          "toDateTime64(toStartOfInterval(Duration / 1000, INTERVAL 1 MINUTE, 'UTC'), 3, 'UTC')",
        epoch_millis: "toUnixTimestamp64Milli(toDateTime64(Duration / 1000, 3, 'UTC'))",
        from_epoch_millis: "fromUnixTimestamp64Milli(Duration / 1000, 'UTC')",
        iso_timestamp:
          "concat(substring(formatDateTime(toDateTime64(Duration / 1000, 3, 'UTC'), '%Y-%m-%dT%H:%i:%S.%f', 'UTC'), 1, 23), 'Z')",
        list: "array(Duration / 1000, 'a')",
        list_concat: "arrayConcat(array(Duration / 1000), array('a'))",
        list_slice: 'arraySlice(array(Duration / 1000), 1)',
        sha256_hex: 'lower(hex(SHA256(Duration / 1000)))',
      },
      window: { refused: 'definition evaluates a window function' },
    });
  });
});

import { describe, expect, it, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DefinitionName } from '@noemata/sql/compile/expand_definitions.ts';
import { DefinitionExpander } from '@noemata/sql/compile/expand_definitions.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import type { ExpressionScalarFixture } from '../../testing/view_fixtures.ts';
import { parameterizedViewOf } from '../../testing/view_fixtures.ts';
import { buildViewSpec } from '../build_view_spec.ts';
import type { InlineParameters } from './definition_keys.ts';
import { DefinitionKeys, NO_PARAMETERS } from './definition_keys.ts';

const SCALARS: [string, ExpressionScalarFixture][] = [
  ['IsError', { title: 'IsError', expression: "StatusCode = 'Error'" }],
  ['ServiceName', { title: 'ServiceName', expression: 'lower(ServiceName)' }],
  ['Errors', { title: 'Errors', expression: 'countIf(IsError)' }],
  ['ErrorRate', { title: 'ErrorRate', expression: 'Errors / Requests' }],
  ['Slow', { title: 'Slow', expression: 'Duration > 1000 AND NOT IsError' }],
  ['OnHost', { title: 'OnHost', expression: 'HostName = {HostName:String}' }],
  ['Buckets', { title: 'Buckets', expression: 'arrayMap(x -> x + {Step:UInt8}, Values)' }],
];

const SPEC = buildViewSpec(
  parameterizedViewOf({ spans: { table: 'otel_traces', scalars: new Map(SCALARS) } }),
  clickhouseDialect,
).tables.get('spans')!;

/** Replaces a leaf's placeholders with the literals of `values`. */
function inline(values: Record<string, string>): InlineParameters {
  return (leaf) => {
    let { sql } = clickhouseDialect.render(leaf);
    for (const [name, literal] of Object.entries(values)) {
      sql = sql.replace(new RegExp(`\\{${name}:\\w+\\}`, 'g'), literal);
    }
    return sql.includes('{')
      ? undefined
      : clickhouseDialect.parseExpressionOrThrow(q.uncached, sql);
  };
}

function expanded(keys: DefinitionKeys, sql: string): string | { refused: string } {
  const result = keys.expand(clickhouseDialect.parseExpressionOrThrow(q.uncached, sql));
  return 'refused' in result ? result : clickhouseDialect.render(result.expression).sql;
}

describe('DefinitionKeys.ofSpec', () => {
  it('expands row scalars and preserves aggregate and measure names', () => {
    const { scope } = DefinitionKeys.ofSpec(
      testInterning.cached,
      SPEC,
      ['Requests'],
      clickhouseDialect,
      NO_PARAMETERS,
    );
    expect(
      Object.fromEntries(
        [...scope].map(([name, resolved]) => [
          name,
          'body' in resolved ? clickhouseDialect.render(resolved.body).sql : resolved,
        ]),
      ),
    ).toEqual({
      IsError: "StatusCode = 'Error'",
      ServiceName: 'lower(ServiceName)',
      Slow: 'Duration > 1000 AND NOT IsError',
      OnHost: 'HostName = {HostName:String}',
      Buckets: 'arrayMap(x -> x + {Step:UInt8}, Values)',
      Requests: { kept: {} },
      Errors: { kept: {} },
      ErrorRate: { kept: {} },
    });
  });

  it('replaces each placeholder by its value and keeps the expression around it', () => {
    const keys = DefinitionKeys.ofSpec(
      testInterning.cached,
      SPEC,
      [],
      clickhouseDialect,
      inline({ HostName: "'a'", Step: '2' }),
    );
    expect({
      scalar: expanded(keys, 'OnHost AND Slow'),
      opaque: expanded(keys, 'Buckets'),
      literal: keys.key(clickhouseDialect.parseExpressionOrThrow(q.uncached, 'OnHost')),
      written: keys.key(clickhouseDialect.parseExpressionOrThrow(q.uncached, "HostName = 'a'")),
    }).toEqual({
      scalar: "HostName = 'a' AND (Duration > 1000 AND NOT StatusCode = 'Error')",
      opaque: 'arrayMap(x -> x + 2, Values)',
      literal: keys.formKey(clickhouseDialect.parseExpressionOrThrow(q.uncached, "HostName = 'a'")),
      written: keys.formKey(clickhouseDialect.parseExpressionOrThrow(q.uncached, "HostName = 'a'")),
    });
  });

  it('refuses a placeholder the view binds no value for', () => {
    const keys = DefinitionKeys.ofSpec(
      testInterning.cached,
      SPEC,
      [],
      clickhouseDialect,
      inline({ Step: '2' }),
    );
    expect({
      unbound: expanded(keys, 'OnHost'),
      bound: expanded(keys, 'Buckets'),
      key: keys.key(clickhouseDialect.parseExpressionOrThrow(q.uncached, 'OnHost')),
    }).toEqual({
      unbound: { refused: 'the definition reads a placeholder the view binds no value for' },
      bound: 'arrayMap(x -> x + 2, Values)',
      key: undefined,
    });
  });

  it('returns an expression without a bound value as it is', () => {
    const keys = DefinitionKeys.ofSpec(
      testInterning.cached,
      SPEC,
      [],
      clickhouseDialect,
      inline({}),
    );
    const node: QueryExpressionNode = clickhouseDialect.parseExpressionOrThrow(
      q.uncached,
      "StatusCode = 'Ok'",
    );
    const result = keys.expand(node);
    expect('refused' in result ? result : result.expression).toEqual(node);
  });
});

describe('DefinitionKeys.key', () => {
  const parse = (sql: string) => clickhouseDialect.parseExpressionOrThrow(q.uncached, sql);

  /** A scope whose scalar `Flag` reads `column` and whose scalar `Bound` reads a placeholder. */
  function scope(column: string): Map<string, DefinitionName> {
    return new Map<string, DefinitionName>([
      ['Flag', { body: parse(`${column} = 'x'`), column: true }],
      ['Bound', { body: parse(`${column} = {Value:String}`), column: true }],
      ['Total', { kept: {} }],
      ['Elsewhere', { refused: 'Elsewhere is a column of another table' }],
    ]);
  }

  /** Counts the expansions `run` starts. */
  function expansions(run: () => void): number {
    const spy = vi.spyOn(DefinitionExpander.prototype, 'expandInlining');
    try {
      run();
      return spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
  }

  it('computes the same key for keys whose scopes hold the same names and bodies', () => {
    const names = scope('SharedColumn');
    const first = new DefinitionKeys(names, clickhouseDialect, NO_PARAMETERS, {
      build: testInterning.cached,
    });
    const second = new DefinitionKeys(new Map(names), clickhouseDialect, NO_PARAMETERS, {
      build: testInterning.cached,
    });
    const other = new DefinitionKeys(scope('OtherColumn'), clickhouseDialect, NO_PARAMETERS, {
      build: testInterning.cached,
    });
    const node = parse('Flag AND SharedColumn > 1');
    const keys: Record<string, string | undefined> = {};
    const counted = expansions(() => {
      keys.first = first.key(node);
      keys.second = second.key(node);
      keys.other = other.key(node);
      keys.name = first.key(q.uncached.ident('Flag'));
      keys.sameName = second.key(q.uncached.ident('Flag'));
    });
    expect({
      expansions: counted,
      second: keys.second === keys.first,
      other: keys.other === keys.first,
      name: keys.name,
      sameName: keys.sameName,
    }).toEqual({
      expansions: 5,
      second: true,
      other: false,
      name: first.formKey(parse("SharedColumn = 'x'")),
      sameName: first.formKey(parse("SharedColumn = 'x'")),
    });
  });

  it('returns no key on each call for an expression that does not expand', () => {
    const names = scope('RefusedColumn');
    const first = new DefinitionKeys(names, clickhouseDialect, NO_PARAMETERS, {
      build: testInterning.cached,
    });
    const second = new DefinitionKeys(new Map(names), clickhouseDialect, NO_PARAMETERS, {
      build: testInterning.cached,
    });
    const node = parse('Elsewhere + RefusedColumn');
    const keys: Record<string, string | undefined> = {};
    const counted = expansions(() => {
      keys.first = first.key(node);
      keys.again = first.key(node);
      keys.second = second.key(node);
    });
    expect({ expansions: counted, ...keys }).toEqual({
      expansions: 3,
      first: undefined,
      again: undefined,
      second: undefined,
    });
  });

  it('does not share a key whose expansion inlined a bound value', () => {
    const names = scope('BoundColumn');
    const a = new DefinitionKeys(names, clickhouseDialect, inline({ Value: "'a'" }), {
      build: testInterning.cached,
    });
    const b = new DefinitionKeys(new Map(names), clickhouseDialect, inline({ Value: "'b'" }), {
      build: testInterning.cached,
    });
    const keys: Record<string, string | undefined> = {};
    const counted = expansions(() => {
      keys.a = a.key(parse('Bound'));
      keys.b = b.key(parse('Bound'));
      // Each expander reuses its expansion of `Bound`, which records the inlined value.
      keys.aReused = a.key(parse('Bound OR Flag'));
      keys.bReused = b.key(parse('Bound OR Flag'));
    });
    expect({ expansions: counted, ...keys }).toEqual({
      expansions: 4,
      a: a.formKey(parse("BoundColumn = 'a'")),
      b: a.formKey(parse("BoundColumn = 'b'")),
      aReused: a.formKey(parse("BoundColumn = 'a' OR BoundColumn = 'x'")),
      bReused: a.formKey(parse("BoundColumn = 'b' OR BoundColumn = 'x'")),
    });
  });

  it('computes the same key at a select-alias position for alias maps with structurally equal expressions', () => {
    const keys = new DefinitionKeys(scope('AliasColumn'), clickhouseDialect, NO_PARAMETERS, {
      build: testInterning.cached,
    });
    const aliases = new Map([['x', NodeRead.of(parse('Flag'))]]);
    const node = parse('x OR AliasColumn > 0');
    const found: Record<string, string | undefined> = {};
    const counted = expansions(() => {
      found.aliases = keys.key(node, { aliases });
      found.sameAliases = keys.key(node, { aliases: new Map(aliases) });
      found.equalAliases = keys.key(node, {
        aliases: new Map([['x', NodeRead.of(q.uncached.ident('Flag'))]]),
      });
      found.ownAlias = keys.key(node, { aliases, alias: 'x' });
      found.otherAliases = keys.key(node, {
        aliases: new Map([['x', NodeRead.of(parse('Total'))]]),
      });
    });
    expect({ expansions: counted, ...found }).toEqual({
      expansions: 5,
      aliases: keys.formKey(parse("AliasColumn = 'x' OR AliasColumn > 0")),
      sameAliases: keys.formKey(parse("AliasColumn = 'x' OR AliasColumn > 0")),
      equalAliases: keys.formKey(parse("AliasColumn = 'x' OR AliasColumn > 0")),
      ownAlias: keys.formKey(parse('x OR AliasColumn > 0')),
      otherAliases: keys.formKey(parse('Total OR AliasColumn > 0')),
    });
  });
});

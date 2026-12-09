import { describe, expect, it } from 'vitest';
import {
  bindPlaceholders,
  placeholderLiteral,
  type PlaceholderValues,
} from '@noemata/sql/compile/placeholder_values.ts';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from './dialect.ts';
import { clickhousePlaceholderLiteral } from './placeholder_literal.ts';

const values =
  (record: Record<string, unknown>): PlaceholderValues =>
  (name) =>
    Object.hasOwn(record, name) ? { value: record[name] } : undefined;

const render = (node: Parameters<typeof clickhouseDialect.render>[0] | undefined) =>
  node === undefined ? undefined : clickhouseDialect.render(node).sql;

describe('clickhousePlaceholderLiteral', () => {
  it('writes the literal of each scalar type and refuses the rest', () => {
    expect(
      Object.fromEntries(
        (
          [
            ['String', "it's"],
            ['FixedString(4)', 'abcd'],
            ['DateTime64(9)', '2026-01-01 00:00:00'],
            ['UInt64', 42],
            ['Int32', -5],
            ['Float64', '1.5'],
            ['UInt8', 'x'],
            ['Bool', true],
            ['Identifier', 'db.table'],
            ['Array(String)', ['a']],
          ] as const
        ).map(([type, value]) => [
          `${type} ${String(value)}`,
          render(clickhousePlaceholderLiteral(type, value)),
        ]),
      ),
    ).toEqual({
      "String it's": "'it\\'s'",
      'FixedString(4) abcd': "'abcd'",
      'DateTime64(9) 2026-01-01 00:00:00': "'2026-01-01 00:00:00'",
      'UInt64 42': '42',
      'Int32 -5': '-5',
      'Float64 1.5': '1.5',
      'UInt8 x': undefined,
      'Bool true': 'true',
      'Identifier db.table': 'db.table',
      'Array(String) a': undefined,
    });
  });
});

describe('bindPlaceholders', () => {
  const where = clickhouseDialect.parseExpressionOrThrow(
    q.uncached,
    "ServiceName = {ServiceName:String} AND Port = {Port:UInt16} AND Host = {Host:String} AND x = 'a'",
  );

  it('replaces each placeholder with a value and keeps the others', () => {
    expect(
      render(
        bindPlaceholders(where, values({ ServiceName: 'checkout', Port: 8080 }), clickhouseDialect),
      ),
    ).toBe("ServiceName = 'checkout' AND Port = 8080 AND Host = {Host:String} AND x = 'a'");
  });

  it('returns the node itself when no placeholder has a value', () => {
    expect(bindPlaceholders(where, values({}), clickhouseDialect)).toBe(where);
  });

  it('binds a bound parameter to its own value', () => {
    expect(
      render(
        bindPlaceholders(
          q.uncached.binary(
            q.uncached.ident('host'),
            { equal: {} },
            q.uncached.param('HostName', 'web-1', 'string'),
          ),
          values({}),
          clickhouseDialect,
        ),
      ),
    ).toBe("host = 'web-1'");
  });
});

describe('placeholderLiteral', () => {
  it('refuses a placeholder inside other text', () => {
    expect(
      placeholderLiteral(
        q.uncached.syntax.expression('concat({A:String}, {B:String})'),
        values({ A: 'a', B: 'b' }),
        clickhouseDialect,
      ),
    ).toBeUndefined();
  });

  it('prefers the syntax leaf’s own value for its placeholder', () => {
    expect(
      render(
        placeholderLiteral(
          q.uncached.syntax.expression({ sql: '{A:String}', parameters: { A: 'own' } }),
          values({ A: 'other' }),
          clickhouseDialect,
        ),
      ),
    ).toBe("'own'");
  });
});

import { describe, expect, test } from 'vitest';
import { ts } from './tiny_schema.ts';
import { isDefinitionSchema, type Schema } from './schema.ts';
import {
  definitionChainAtValue,
  propertyKeysOf,
  resolveSchemaAtPath,
  type SchemaPath,
} from './resolve_schema_at_path.ts';

/** Definition names along the leaf chain at `path`, outermost first. */
function namesAt(root: Schema, path: SchemaPath, value?: unknown): string[] | undefined {
  const leaf = resolveSchemaAtPath(root, path, value);
  if (leaf === undefined) {
    return undefined;
  }
  return definitionChainAtValue(leaf, readPath(value, path)).map((d) =>
    isDefinitionSchema(d) ? d.name : '?',
  );
}

function readPath(value: unknown, path: SchemaPath): unknown {
  let cursor = value;
  for (const segment of path) {
    if (cursor == null || typeof cursor !== 'object') {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[String(segment)];
  }
  return cursor;
}

const scalar = ts.def('QueryValueExpressionText', ts.def('QueryFragmentText', ts.string()));
const column = ts.def('QueryColumnIdentifierText', ts.def('QueryFragmentText', ts.string()));
const table = ts.def('QueryTableExpressionText', ts.def('QueryFragmentText', ts.string()));
const fragment = ts.def('QueryFragment', ts.oneOf([ts.string(), ts.object({ sql: ts.string() })]));
const where = ts.def('QueryWhereExpression', fragment);

describe('resolveSchemaAtPath + definitionChainAtValue', () => {
  test('descends object properties to a named definition', () => {
    const root = ts.object({ x1: scalar, y: column });
    expect(namesAt(root, ['x1'])).toEqual(['QueryValueExpressionText', 'QueryFragmentText']);
    expect(namesAt(root, ['y'])).toEqual(['QueryColumnIdentifierText', 'QueryFragmentText']);
  });

  test('returns undefined for a missing property or a path past a leaf', () => {
    const root = ts.object({ x1: scalar });
    expect(namesAt(root, ['nope'])).toBe(undefined);
    expect(namesAt(root, ['x1', 'deeper'], { x1: 'a' })).toBe(undefined);
  });

  test('descends a tagged union by its discriminator key', () => {
    const waterfall = ts.robject({
      '@block/waterfall': ts.object({ from: table, x1: scalar }),
    });
    const stat = ts.robject({ '@block/stat': ts.object({ value: scalar }) });
    const block = ts.taggedUnion([waterfall, stat]);

    const value = { '@block/waterfall': { x1: 'toUnixTimestamp(ts)', from: 't' } };
    expect(namesAt(block, ['@block/waterfall', 'x1'], value)?.[0]).toBe('QueryValueExpressionText');
    expect(namesAt(block, ['@block/waterfall', 'from'], value)?.[0]).toBe(
      'QueryTableExpressionText',
    );
    expect(
      namesAt(block, ['@block/stat', 'value'], { '@block/stat': { value: 'count()' } })?.[0],
    ).toBe('QueryValueExpressionText');
  });

  test('keeps the outer definition name for a union-bodied definition (where)', () => {
    const root = ts.object({ where });
    expect(namesAt(root, ['where'], { where: "ServiceName = 'api'" })).toEqual([
      'QueryWhereExpression',
      'QueryFragment',
    ]);
  });

  test('narrows a oneOf leaf to the branch matching the value type', () => {
    const scalarObject = ts.object({ expression: scalar, title: ts.string() });
    const viewScalar = ts.oneOf([scalar, scalarObject]);
    const root = ts.object({ foo: viewScalar });

    expect(namesAt(root, ['foo'], { foo: 'count()' })?.[0]).toBe('QueryValueExpressionText');
    expect(namesAt(root, ['foo', 'expression'], { foo: { expression: 'count()' } })?.[0]).toBe(
      'QueryValueExpressionText',
    );
  });

  test('selects the union branch that can navigate the next segment', () => {
    const tableRef = ts.object({ table: table });
    const frameRef = ts.object({ frame: ts.string() });
    const from = ts.oneOf([tableRef, frameRef]);
    const root = ts.object({ from });
    expect(namesAt(root, ['from', 'table'], { from: { table: 'spans' } })?.[0]).toBe(
      'QueryTableExpressionText',
    );
  });

  test('descends arrays via index', () => {
    const root = ts.object({ columns: ts.array(column) });
    expect(namesAt(root, ['columns', 0], { columns: ['a', 'b'] })?.[0]).toBe(
      'QueryColumnIdentifierText',
    );
    expect(namesAt(root, ['columns', 2], { columns: ['a'] })?.[0]).toBe(
      'QueryColumnIdentifierText',
    );
  });

  test('descends through allOf-composed objects', () => {
    const base = ts.object({ from: table });
    const extra = ts.object({ x1: scalar });
    const composed = ts.allOf([base, extra]);
    expect(namesAt(composed, ['x1'], { x1: 'a', from: 't' })?.[0]).toBe('QueryValueExpressionText');
    expect(namesAt(composed, ['from'], { x1: 'a', from: 't' })?.[0]).toBe(
      'QueryTableExpressionText',
    );
  });

  test('descends if/then/else by the value matching the `if` condition', () => {
    // An object with `@expr/` keys selects `then`; other values select `else`.
    // The condition also requires at least one property.
    const exprShape = ts.raw<unknown>({
      type: 'object',
      properties: {},
      minProperties: 1,
      propertyNames: { type: 'string', pattern: '^@expr/' },
    });
    const query = ts.robject({ '@expr/query': ts.object({ from: table, select: column }) });
    const literal = ts.object({ alias: scalar });
    const expressible = ts.ifThenElse(exprShape, query, literal);
    const root = ts.object({ value: expressible });

    expect(
      namesAt(root, ['value', '@expr/query', 'from'], {
        value: { '@expr/query': { from: 'spans' } },
      })?.[0],
    ).toBe('QueryTableExpressionText');
    // A non-`@expr/` object fails the `if` pattern → `else` branch.
    expect(namesAt(root, ['value', 'alias'], { value: { alias: 'count()' } })?.[0]).toBe(
      'QueryValueExpressionText',
    );
    // An empty object fails `minProperties` → `else` branch.
    expect(resolveSchemaAtPath(root, ['value', '@expr/query', 'from'], { value: {} })).toBe(
      undefined,
    );
  });

  test('follows lazy schemas', () => {
    const root = ts.object({ x1: ts.lazy(() => scalar) });
    expect(namesAt(root, ['x1'])?.[0]).toBe('QueryValueExpressionText');
  });

  test('falls back to additionalProperties for unknown keys', () => {
    const root = ts.object({}, { additionalProperties: scalar });
    expect(namesAt(root, ['anything'], { anything: 'x' })?.[0]).toBe('QueryValueExpressionText');
  });

  test('an unrecognizable union leaf yields an empty chain', () => {
    const root = ts.object({ foo: ts.oneOf([ts.string(), ts.number()]) });
    // Neither branch contains a named definition.
    expect(namesAt(root, ['foo'], { foo: 'x' })).toEqual([]);
  });
});

describe('propertyKeysOf', () => {
  const keys = (schema: Schema): string[] => propertyKeysOf(schema).sort();

  test('lists declared properties', () => {
    expect(keys(ts.object({ hosts: ts.string(), default_database: ts.string() }))).toEqual([
      'default_database',
      'hosts',
    ]);
  });

  test('unions the keys of every union branch', () => {
    const fs = ts.oneOf([
      ts.robject({ remote: ts.robject({ database: ts.string() }) }),
      ts.robject({ local: ts.robject({}) }),
    ]);
    expect(keys(fs)).toEqual(['local', 'remote']);
  });

  test('unwraps definitions and lazies', () => {
    const named = ts.def('Named', ts.robject({ a: ts.string() }));
    expect(keys(named)).toEqual(['a']);
    expect(keys(ts.lazy(() => named))).toEqual(['a']);
  });

  test('descends allOf members', () => {
    const composed = ts.allOf([ts.object({ a: ts.string() }), ts.object({ b: ts.string() })]);
    expect(keys(composed)).toEqual(['a', 'b']);
  });

  test('lists a tagged union by its discriminator keys', () => {
    const tagged = ts.taggedUnion([
      ts.robject({ '@block/badge': ts.robject({}) }),
      ts.robject({ '@block/box': ts.robject({}) }),
    ]);
    expect(keys(tagged)).toEqual(['@block/badge', '@block/box']);
  });

  test('yields nothing for a leaf or an open map', () => {
    expect(keys(ts.string())).toEqual([]);
    // Open maps declare no property keys. Resolve a requested key to distinguish
    // an open map from a closed object.
    const open = ts.object({}, { additionalProperties: ts.number() });
    expect(keys(open)).toEqual([]);
    expect(resolveSchemaAtPath(open, ['max_threads'])).toBeDefined();
    expect(resolveSchemaAtPath(ts.robject({ a: ts.string() }), ['max_threads'])).toBeUndefined();
  });

  test('terminates on a self-referential union branch', () => {
    // Enumeration follows lazy union branches until COMBINATOR_MAX_DEPTH.
    const selfRef: Schema = ts.def(
      'SelfRef',
      ts.oneOf([ts.robject({ a: ts.string() }), ts.lazy(() => selfRef)]),
    );
    expect(keys(selfRef)).toEqual(['a']);
  });

  test('stops at the variant keys of a sampler-shaped recursive union', () => {
    const sampler: Schema = ts.def(
      'Sampler',
      ts.oneOf([
        ts.robject({ always_on: ts.robject({}) }),
        ts.robject({ parent_based: ts.robject({ root: ts.lazy(() => sampler) }) }),
      ]),
    );
    expect(keys(sampler)).toEqual(['always_on', 'parent_based']);
  });

  describe('if/then/else agrees with resolveSchemaAtPath', () => {
    const conditional = ts.ifThenElse(
      ts.raw<unknown>({
        type: 'object',
        properties: {},
        minProperties: 1,
        propertyNames: { type: 'string', pattern: '^@expr/' },
      }),
      ts.robject({ '@expr/query': ts.string() }),
      ts.robject({ literal_value: ts.string() }),
    );

    test('without a value, every enumerated key is resolvable', () => {
      // Without a value, both branches contribute keys and resolve those keys.
      expect(keys(conditional)).toEqual(['@expr/query', 'literal_value']);
      for (const key of keys(conditional)) {
        expect(resolveSchemaAtPath(conditional, [key])).toBeDefined();
      }
    });

    test('a value decides the arm for both', () => {
      const literal = { literal_value: 'x' };
      expect(propertyKeysOf(conditional, literal)).toEqual(['literal_value']);
      expect(resolveSchemaAtPath(conditional, ['literal_value'], literal)).toBeDefined();
      expect(resolveSchemaAtPath(conditional, ['@expr/query'], literal)).toBeUndefined();

      const expression = { '@expr/query': 'x' };
      expect(propertyKeysOf(conditional, expression)).toEqual(['@expr/query']);
      expect(resolveSchemaAtPath(conditional, ['@expr/query'], expression)).toBeDefined();
    });
  });
});

describe('composed schema navigation', () => {
  test('preserves named constraints on the same property through intersections', () => {
    const root = ts.allOf([
      ts.object({ value: ts.any() }),
      ts.object({ value: ts.allOf([where, ts.string({ minLength: 1 })]) }),
    ]);
    expect(namesAt(root, ['value'], { value: 'x > 0' })).toEqual([
      'QueryWhereExpression',
      'QueryFragment',
    ]);
  });

  test('navigates properties declared beside a combinator and numeric object keys', () => {
    const root = ts.defaults({ type: 'array', items: scalar }, ts.any());
    expect(namesAt(root, [2], ['a', 'b', 'c'])).toEqual([
      'QueryValueExpressionText',
      'QueryFragmentText',
    ]);
    expect(
      namesAt(ts.object({}, { additionalProperties: scalar }), ['0'], { '0': 'count()' }),
    ).toEqual(['QueryValueExpressionText', 'QueryFragmentText']);
  });

  test('chooses object unions using required discriminators and exclusions', () => {
    const root = ts.oneOf([
      ts.allOf([
        ts.object({ value: column }),
        ts.raw({ not: { type: 'object', properties: {}, required: ['sql'] } }),
      ]),
      ts.robject({ sql: ts.string(), value: scalar }),
    ]);
    expect(namesAt(root, ['value'], { sql: 'SELECT 1', value: 'sum(x)' })).toEqual([
      'QueryValueExpressionText',
      'QueryFragmentText',
    ]);
  });

  test('bounds recursive intersections without a consumable path', () => {
    const recursive: Schema = ts.def('Recursive', ts.allOf([ts.lazy(() => recursive)]));
    expect(definitionChainAtValue(recursive, {}).length).toBeGreaterThan(0);
    expect(resolveSchemaAtPath(recursive, ['missing'], {})).toBeUndefined();
  });
});

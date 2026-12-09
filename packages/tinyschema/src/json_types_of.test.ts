import { describe, expect, test } from 'vitest';
import { jsonTypesOf, jsonTypesOverlap, type JSONType } from './json_types_of.ts';
import { ts } from './tiny_schema.ts';
import type { Schema } from './schema.ts';

/** Sorted array (or `'any'`) so `.toEqual()` diffs read clearly. */
function types(schema: Schema): JSONType[] | 'any' {
  const result = jsonTypesOf(schema);
  return result === 'any' ? 'any' : [...result].sort();
}

describe('jsonTypesOf', () => {
  test.each<[string, Schema, JSONType[] | 'any']>([
    ['a string', ts.string(), ['string']],
    ['a number', ts.number(), ['number']],
    ['a boolean', ts.boolean(), ['boolean']],
    ['null', ts.null(), ['null']],
    ['an object', ts.object({ a: ts.string() }), ['object']],
    ['an array', ts.array(ts.string()), ['array']],
    ['a string enum', ts.string({ enum: ts.enum('sm', 'md') }), ['string']],
    ['a oneOf of primitives', ts.oneOf([ts.string(), ts.number()]), ['number', 'string']],
    ['an anyOf of primitives', ts.anyOf([ts.boolean(), ts.null()]), ['boolean', 'null']],
    ['a tuple', ts.tuple([ts.string(), ts.number()]), ['array']],
    ['a definition wrapper', ts.def('S', ts.string()), ['string']],
    ['a lazy wrapper', ts.lazy(() => ts.number()), ['number']],
    ['an unconstrained schema', ts.any(), 'any'],
    ['an allOf (undecidable)', ts.allOf([ts.object({ a: ts.string() })] as const), 'any'],
  ])('reports %s', (_desc, schema, expected) => {
    expect(types(schema)).toEqual(expected);
  });

  test('unions both arms of an if/then/else', () => {
    const schema = ts.ifThenElse(ts.object({}), ts.object({ a: ts.string() }), ts.string());
    expect(types(schema)).toEqual(['object', 'string']);
  });

  test('widens to any when one union branch is undecidable', () => {
    expect(types(ts.oneOf([ts.string(), ts.any()]))).toEqual('any');
  });

  test('reports a multi-type schema by every declared type', () => {
    expect(types(ts.defaults({ type: ['string', 'null'] }, ts.any()))).toEqual(['null', 'string']);
  });

  test('widens to any for a one-armed if/then, which leaves failing instances unconstrained', () => {
    expect(types(ts.defaults({ if: ts.object({}), then: ts.string() }, ts.any()))).toEqual('any');
  });

  test('terminates on a union that recurses through its own definition, widening to any', () => {
    // Exercises the branch walk, not just the outermost `type`: `collect` has to
    // descend the `oneOf` and re-enter `recursive`. The depth bound then widens
    // rather than throwing or reporting a partial type set.
    const recursive: Schema = ts.def('Node', ts.oneOf([ts.string(), ts.lazy(() => recursive)]));
    expect(types(recursive)).toEqual('any');
  });
});

describe('jsonTypesOverlap', () => {
  const set = (...values: JSONType[]) => new Set(values);

  test.each<[string, ReturnType<typeof set> | 'any', ReturnType<typeof set> | 'any', boolean]>([
    ['identical sets', set('string'), set('string'), true],
    ['disjoint sets', set('string'), set('object'), false],
    ['partially shared sets', set('string', 'object'), set('object'), true],
    ['any on the left', 'any', set('string'), true],
    ['any on the right', set('object'), 'any', true],
    ['integer against number', set('integer'), set('number'), true],
    ['number against integer', set('number'), set('integer'), true],
    ['integer against string', set('integer'), set('string'), false],
  ])('%s -> %s', (_desc, candidate, target, expected) => {
    expect(jsonTypesOverlap(candidate, target)).toBe(expected);
  });
});

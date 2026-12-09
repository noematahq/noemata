import { describe, expect, it } from 'vitest';
import { effectiveSchemaHash, type JSONValue, normalizeSchema } from './effective_schema_hash.ts';

const schema = {
  title: 'Panel',
  description: 'A panel.',
  type: 'object',
  required: ['kind', 'title'],
  properties: {
    kind: { enum: ['table', 'plot'], description: 'The block type.' },
    // A property named like an annotation is authored vocabulary.
    title: { type: 'string', default: 'Untitled' },
    size: { oneOf: [{ type: 'number' }, { type: 'string' }] },
    position: { prefixItems: [{ type: 'number' }, { type: 'string' }] },
  },
} satisfies JSONValue;

const { properties } = schema;
const hash = (value: JSONValue) =>
  effectiveSchemaHash([{ fileName: 'blocks.json', schema: value }]);

describe('normalizeSchema', () => {
  it('removes annotations and sorts the lists whose order has no meaning', () => {
    expect(normalizeSchema(schema)).toEqual({
      type: 'object',
      required: ['kind', 'title'],
      properties: {
        kind: { enum: ['plot', 'table'] },
        title: { type: 'string', default: 'Untitled' },
        size: { oneOf: [{ type: 'number' }, { type: 'string' }] },
        position: { prefixItems: [{ type: 'number' }, { type: 'string' }] },
      },
    });
  });
});

describe('effectiveSchemaHash', () => {
  it('ignores annotations, key order, and the order of unions, enums, and required properties', () => {
    const rewritten = {
      properties: {
        position: properties.position,
        size: {
          oneOf: [{ type: 'string' }, { type: 'number' }],
          title: 'Size',
        },
        title: { default: 'Untitled', type: 'string', examples: ['CPU'] },
        kind: { enum: ['plot', 'table'], deprecated: false },
      },
      required: ['title', 'kind'],
      type: 'object',
      $comment: 'generated',
    };
    expect(hash(rewritten)).toBe(hash(schema));
  });

  it.each([
    ['a new property', { ...schema, properties: { ...properties, icon: {} } }],
    [
      'a new enum value',
      {
        ...schema,
        properties: { ...properties, kind: { enum: ['table', 'plot', 'text'] } },
      },
    ],
    ['a new required property', { ...schema, required: ['kind', 'title', 'size'] }],
    [
      'a changed default',
      { ...schema, properties: { ...properties, title: { type: 'string', default: '' } } },
    ],
    [
      'reordered tuple items',
      {
        ...schema,
        properties: {
          ...properties,
          position: { prefixItems: [{ type: 'string' }, { type: 'number' }] },
        },
      },
    ],
  ])('changes with %s', (_name, changed) => {
    expect(hash(changed)).not.toBe(hash(schema));
  });

  it('changes when a schema moves to another document', () => {
    expect(effectiveSchemaHash([{ fileName: 'page.json', schema }])).not.toBe(hash(schema));
  });
});

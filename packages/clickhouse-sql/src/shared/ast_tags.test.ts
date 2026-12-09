import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AST_FIRST_DIALECT_TAG, AST_MAX_FIELDS, AST_TAG_BITS } from '@noemata/sql/ast/ast_words.ts';
import { AST_FAMILIES, AST_ROOTS, AST_SHAPES, AST_TAG } from '../../artifacts/ast_tags.ts';
import { generateASTTags } from '../../scripts/generate_ast_tags.ts';

describe('the generated tag table', () => {
  it('is what the generator derives from ast.ts', () => {
    const generated = generateASTTags(readFileSync(new URL('./ast.ts', import.meta.url), 'utf8'));
    expect(generated).toEqual({ shapes: AST_SHAPES, families: AST_FAMILIES, roots: AST_ROOTS });
  });

  it('keeps the tags and field counts within what a record holds', () => {
    const shapes = AST_SHAPES.flatMap((shape, tag) => (shape === null ? [] : [{ tag, shape }]));
    expect(shapes[0]!.tag).toBe(AST_FIRST_DIALECT_TAG);
    expect(shapes.at(-1)!.tag).toBeLessThan(1 << AST_TAG_BITS);
    expect(Math.max(...shapes.map(({ shape }) => shape.fields.length))).toBeLessThanOrEqual(
      AST_MAX_FIELDS,
    );
    expect(Object.fromEntries(shapes.map(({ tag, shape }) => [shape.name, tag]))).toEqual(AST_TAG);
  });

  it('rejects a union with two members that the encoder cannot tell apart, and names the property', () => {
    const source = readFileSync(new URL('./ast.ts', import.meta.url), 'utf8');
    const declaration = 'export interface ClickHouseWithClause {';
    expect(source).toContain(declaration);
    const withUnion = (members: string) =>
      source.replace(declaration, `${declaration}\n  probe?: ${members};`);
    expect(() =>
      generateASTTags(withUnion('ClickHouseOrderByAll | ClickHouseQueryParameter')),
    ).toThrow('the union of with_clause_probe has two members that are each an object');
    expect(() => generateASTTags(withUnion('string[] | boolean[]'))).toThrow(
      'the union of with_clause_probe has two members that are each an array',
    );
    expect(
      generateASTTags(withUnion('string | boolean | string[] | ClickHouseOrderByAll')).shapes.find(
        (shape) => shape?.name === 'with_clause',
      )?.fields,
    ).toContain('probe');
  });

  it('describes a number as an integer, as in the placeholders of a raw record', () => {
    expect({
      raw: AST_SHAPES[AST_TAG.raw],
      placeholder: AST_SHAPES[AST_TAG.raw_placeholder],
    }).toEqual({
      raw: {
        name: 'raw',
        form: 'fields',
        fields: ['sql', 'placeholders'],
        types: ['string', { list: { record: AST_TAG.raw_placeholder } }],
      },
      placeholder: {
        name: 'raw_placeholder',
        form: 'plain',
        fields: ['name', 'type', 'start', 'end'],
        types: ['string', 'string', 'integer', 'integer'],
      },
    });
  });

  it('gives every node kind of the tree a variant shape', () => {
    expect(Object.keys(AST_FAMILIES.node).sort()).toEqual([
      'aliased',
      'array',
      'array_join',
      'between',
      'bool',
      'call',
      'case',
      'cast',
      'columns',
      'derived',
      'extract',
      'identifier',
      'interval',
      'join',
      'lambda',
      'map',
      'null',
      'number',
      'param',
      'raw',
      'select',
      'set_operation',
      'star',
      'string',
      'subquery',
      'table',
      'table_function',
      'tuple',
    ]);
  });
});

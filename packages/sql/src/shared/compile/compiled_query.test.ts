import { describe, expect, test } from 'vitest';
import type { QueryDialect } from '../query_dialect.ts';
import {
  q,
  type QueryRenderOptions,
  type QuerySyntaxNode,
  type RenderedQuery,
} from '../query_node.ts';
import { countingRenders } from '../testing/counting_renders.ts';
import { renderCompiledQuery } from './compiled_query.ts';
import { derivedDialect, structuralDialect } from './test_dialect.ts';

/**
 * The structural dialect with a `render` that prints a syntax leaf's text as the
 * statement and a scan that reads `{name:Type}` placeholders, except in text
 * marked unreadable.
 */
const dialect: QueryDialect = derivedDialect(structuralDialect, {
  render: (node: QuerySyntaxNode): RenderedQuery =>
    node.body.parameters === undefined
      ? { sql: node.text }
      : { sql: node.text, parameters: node.body.parameters },
  scanPlaceholders: (sql: string) =>
    sql.includes('/*unreadable*/')
      ? []
      : [...sql.matchAll(/\{(\w+):(\w+)\}/g)].map((match) => ({
          name: match[1]!,
          type: match[2]!,
          start: match.index,
          end: match.index + match[0].length,
        })),
});

describe('renderCompiledQuery', () => {
  test('binds the view parameters the statement references, and leaves the rest out', () => {
    const rendered = renderCompiledQuery(
      {
        node: q.uncached.syntax.statement(
          'SELECT * FROM t WHERE ServiceName = {ServiceName:String}',
        ),
        parameters: { ServiceName: 'web', TraceId: 'abc' },
        interning: q.process,
      },
      dialect,
    );
    expect(rendered).toEqual({
      sql: 'SELECT * FROM t WHERE ServiceName = {ServiceName:String}',
      parameters: { ServiceName: 'web' },
    });
  });

  test('renders the same statement from routes that differ only in an unreferenced value', () => {
    const over = (TraceId: string) =>
      renderCompiledQuery(
        {
          node: q.uncached.syntax.statement('SELECT count() FROM t'),
          parameters: { TraceId },
          interning: q.process,
        },
        dialect,
      );
    expect(over('a')).toEqual(over('b'));
    expect(over('a')).toEqual({ sql: 'SELECT count() FROM t' });
  });

  test('binds by the placeholders the renderer recorded, without scanning the SQL', () => {
    // The scan reads this text as unreadable, which would bind every value.
    const sql = 'SELECT {ServiceName:String} /*unreadable*/';
    const recording = derivedDialect(dialect, {
      render: (): RenderedQuery => ({
        sql,
        placeholders: [{ name: 'ServiceName', type: 'String', start: 7, end: 27 }],
      }),
    });
    const rendered = renderCompiledQuery(
      {
        node: q.uncached.syntax.statement(sql),
        parameters: { ServiceName: 'web', TraceId: 'abc' },
        interning: q.process,
      },
      recording,
    );
    expect(rendered.parameters).toEqual({ ServiceName: 'web' });
  });

  test("the rendered node's own parameters win over the view's", () => {
    const rendered = renderCompiledQuery(
      {
        node: q.uncached.syntax.statement({
          sql: 'SELECT {ServiceName:String}',
          parameters: { ServiceName: 'from-node' },
        }),
        parameters: { ServiceName: 'from-view' },
        interning: q.process,
      },
      dialect,
    );
    expect(rendered.parameters).toEqual({ ServiceName: 'from-node' });
  });

  test('renders a compiled tree on each call when bound parameters preserve its placeholders', () => {
    const node = q.uncached.syntax.statement(
      'SELECT * FROM kept WHERE ServiceName = {ServiceName:String}',
    );
    const { result, renders } = countingRenders(dialect, () => ({
      first: renderCompiledQuery(
        { node, parameters: { ServiceName: 'web' }, interning: q.process },
        dialect,
      ),
      second: renderCompiledQuery(
        { node, parameters: { ServiceName: 'api' }, interning: q.process },
        dialect,
      ),
      unbound: renderCompiledQuery({ node, parameters: {}, interning: q.process }, dialect),
    }));
    expect({ renders, ...result }).toEqual({
      renders: 3,
      first: { sql: node.text, parameters: { ServiceName: 'web' } },
      second: { sql: node.text, parameters: { ServiceName: 'api' } },
      unbound: { sql: node.text },
    });
  });

  test('renames a tree parameter when a bound parameter has the same name', () => {
    // A tree parameter that conflicts with a bound parameter receives a fresh name.
    const renaming: QueryDialect = derivedDialect(dialect, {
      render: (node: QuerySyntaxNode, options?: QueryRenderOptions): RenderedQuery =>
        options?.parameters !== undefined && 'ServiceName' in options.parameters
          ? {
              sql: node.text.replace('{ServiceName:', '{ServiceName_0:'),
              parameters: { ServiceName_0: node.body.parameters?.['ServiceName'] },
            }
          : dialect.render(node),
    });
    const node = q.uncached.syntax.statement({
      sql: 'SELECT {ServiceName:String} FROM renamed',
      parameters: { ServiceName: 'from-node' },
    });
    expect(
      renderCompiledQuery({ node, parameters: { Other: 'x' }, interning: q.process }, renaming),
    ).toEqual({
      sql: 'SELECT {ServiceName:String} FROM renamed',
      parameters: { ServiceName: 'from-node' },
    });
    expect(
      renderCompiledQuery(
        { node, parameters: { ServiceName: 'from-view' }, interning: q.process },
        renaming,
      ),
    ).toEqual({
      sql: 'SELECT {ServiceName_0:String} FROM renamed',
      parameters: { ServiceName_0: 'from-node' },
    });
  });

  test('binds a parameter whose name is an Object.prototype property name', () => {
    const node = q.uncached.syntax.statement(
      'SELECT {__proto__:String}, {constructor:String} FROM proto',
    );
    const { result, renders } = countingRenders(dialect, () => [
      renderCompiledQuery(
        { node, parameters: { ['__proto__']: 'p', constructor: 'c' }, interning: q.process },
        dialect,
      ),
      renderCompiledQuery(
        { node, parameters: { constructor: 'd' }, interning: q.process },
        dialect,
      ),
    ]);
    expect({
      renders,
      own: result.map((query) => Object.keys(query.parameters ?? {})),
      values: result.map((query) => Object.values(query.parameters ?? {})),
    }).toEqual({
      renders: 2,
      own: [['__proto__', 'constructor'], ['constructor']],
      values: [['p', 'c'], ['d']],
    });
  });

  test('keeps a tree parameter named after an Object.prototype property', () => {
    const node = q.uncached.syntax.statement({
      sql: 'SELECT {constructor:String} FROM inherited',
      parameters: { constructor: 'tree' },
    });
    const { result, renders } = countingRenders(dialect, () => [
      renderCompiledQuery({ node, parameters: { Other: 'x' }, interning: q.process }, dialect),
      renderCompiledQuery({ node, parameters: { Other: 'y' }, interning: q.process }, dialect),
    ]);
    expect({ renders, parameters: result.map((query) => query.parameters) }).toEqual({
      renders: 2,
      parameters: [{ constructor: 'tree' }, { constructor: 'tree' }],
    });
  });

  test('keeps every value when the dialect cannot read a statement that has a brace', () => {
    const rendered = renderCompiledQuery(
      {
        node: q.uncached.syntax.statement('SELECT /*unreadable*/ {ServiceName:String}'),
        parameters: { ServiceName: 'web', TraceId: 'abc' },
        interning: q.process,
      },
      dialect,
    );
    expect(rendered.parameters).toEqual({ ServiceName: 'web', TraceId: 'abc' });
  });
});

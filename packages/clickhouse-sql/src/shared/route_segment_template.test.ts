import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { compileQuery } from '@noemata/sql/compile/compile_query.ts';
import type { ViewSpec } from '@noemata/sql/compile/view_spec.ts';
import { viewBinding } from '@noemata/sql/compile/view_spec.ts';
import { ClickHouseDialect } from './dialect.ts';
import { ROUTE_SEGMENT_RESTORES } from './engine/clickhouse_macro_shapes.ts';
import { renderQueryNode } from './render_query_node.ts';
import { prepareRouteSegment } from './route_segment_template.ts';

/** The route encoding written out as plain calls, the form the template stands for. */
function writtenOut(source: QueryExpressionNode): QueryExpressionNode {
  return ROUTE_SEGMENT_RESTORES.reduce(
    (encoded, [escape, character]) =>
      q.uncached.call('replaceAll', [
        encoded,
        q.uncached.string(escape),
        q.uncached.string(character),
      ]),
    q.uncached.call('encodeURLComponent', [source]),
  );
}

type Encode = (source: QueryExpressionNode) => QueryExpressionNode;

describe('prepared route encoding', () => {
  const dialect = new ClickHouseDialect();

  it('preserves SQL and parameter allocation for colliding and nested arguments', () => {
    for (const value of ["a/b !'()*@", '雪\\path', '', '{value:String}']) {
      const encoded = (encode: Encode) => encode(q.uncached.param('value', value, 'string'));
      const query = (encode: Encode) =>
        q.uncached.select({
          items: [
            q.uncached.selectItem(q.uncached.param('value', 'first', 'string')),
            q.uncached.selectItem(encoded(encode)),
            q.uncached.selectItem(encode(encode(q.uncached.param('value', 'last', 'string')))),
          ],
        });
      expect(dialect.render(query(q.uncached.encodeRouteSegment))).toEqual(
        dialect.render(query(writtenOut)),
      );
      expect(dialect.render(encoded(q.uncached.encodeRouteSegment))).toEqual(
        dialect.render(encoded(writtenOut)),
      );
    }
  });

  it('lowers a shared argument in nested levels and preserves level metadata', () => {
    const query = (encode: Encode) => {
      const encoded = encode(
        q.uncached.call('toString', [q.uncached.timeInterval(q.uncached.number(60_000))]),
      );
      return q.uncached.select({
        context: {
          timerange: { start: 0, end: 3600000 },
          resolution: { interval: { value: 1, unit: 'minutes' } },
        },
        items: [
          q.uncached.selectItem(encoded),
          q.uncached.selectItem(
            q.uncached.scalarSubquery(
              q.uncached.select({
                context: { resolution: { interval: { value: 5, unit: 'minutes' } } },
                items: [q.uncached.selectItem(encoded)],
              }),
            ),
          ),
        ],
      });
    };
    const templated = query(q.uncached.encodeRouteSegment);
    expect(dialect.render(templated, { levels: true })).toEqual(
      dialect.render(query(writtenOut), { levels: true }),
    );
    expect(dialect.render(templated).sql).toContain('toString(60000)');
  });

  it('preserves the AST when a view scalar reaches the prepared renderer', () => {
    const spec = (encode: Encode): ViewSpec => ({
      tables: { size: 0, keys: () => [], get: () => undefined, declaring: () => [] },
      scalars: new Map([
        [
          'Route',
          viewBinding(
            q.cached,
            'Route',
            encode(q.uncached.param('name', 'checkout', 'string')),
            dialect,
          ),
        ],
      ]),
      aggregating: new Set(),
      hidden: new Set(),
      parameters: {},
      build: testInterning.cached,
    });
    const query = q.uncached.select({ items: [q.uncached.selectItem(q.uncached.ident('Route'))] });
    const template = prepareRouteSegment();
    const portable = template.bind({ source: q.uncached.param('name', 'checkout', 'string') });
    const templated = q.uncached.select({ items: [q.uncached.selectItem(portable)] });
    const expanded = q.uncached.select({
      items: [q.uncached.selectItem(writtenOut(q.uncached.param('name', 'checkout', 'string')))],
    });
    expect(renderQueryNode(templated, undefined)).toEqual(renderQueryNode(expanded, undefined));
    expect(
      dialect.render(compileQuery(query, spec(q.uncached.encodeRouteSegment), dialect)),
    ).toEqual(dialect.render(compileQuery(query, spec(writtenOut), dialect)));
  });
});

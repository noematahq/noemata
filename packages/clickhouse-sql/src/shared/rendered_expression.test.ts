import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { parseExpression } from './parser.ts';
import { renderedExpression } from './rendered_expression.ts';
import { withoutSpans } from './testing/without_spans.ts';

describe('renderedExpression', () => {
  it('returns the rendered text, its parameters, and the parsed AST', () => {
    const node = q.uncached.call('sumIf', [
      q.uncached.ident('Value'),
      q.uncached.param('host', 'a', 'string'),
    ]);
    const rendered = renderedExpression(node);
    expect({ ...rendered, ast: withoutSpans(rendered.ast) }).toEqual({
      sql: 'sumIf(Value, {qp0:String})',
      parameters: { qp0: 'a' },
      ast: withoutSpans(parseExpression('sumIf(Value, {qp0:String})')),
    });
  });

  it('prints a text leaf from its parse', () => {
    expect(renderedExpression(q.uncached.syntax.expression('a+b')).sql).toBe('a + b');
  });

  it('returns no AST when the printed text does not parse', () => {
    const node = q.uncached.call('abs', [q.uncached.syntax.expression("'unterminated")]);
    expect(renderedExpression(node)).toEqual({
      sql: "abs('unterminated)",
      parameters: undefined,
      ast: null,
    });
  });

  it('renders a time macro from its operands', () => {
    const node = q.uncached.timerange(
      q.uncached.ident('ts'),
      q.uncached.param('start', 0, 'int64'),
      q.uncached.param('end', 60_000, 'int64'),
    );
    const rendered = renderedExpression(node);
    expect({ sql: rendered.sql, parameters: rendered.parameters }).toEqual({
      sql: 'ts >= fromUnixTimestamp64Milli({qp0:Int64}) AND ts < fromUnixTimestamp64Milli({qp1:Int64})',
      parameters: { qp0: 0, qp1: 60_000 },
    });
  });
});

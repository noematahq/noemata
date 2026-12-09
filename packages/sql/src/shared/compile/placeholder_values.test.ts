import { describe, expect, test } from 'vitest';
import { q, type QueryExpressionNode } from '../query_node.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { holdsPlaceholder } from './placeholder_values.ts';
import { structuralDialect } from './test_dialect.ts';

describe('holdsPlaceholder', () => {
  const absolute = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));
  const template = q.template(
    { args: { list: 'expression' }, filter: { optional: 'expression' }, value: 'expression' },
    ({ args, filter, value }, tq) =>
      tq.call('f', [
        absolute.nest({ value }),
        args,
        tq.aggregate('count', { star: {} }, { filter }),
      ]),
  );
  const ident = (name: string): QueryExpressionNode => q.uncached.ident(name);
  const param = q.uncached.param('p', 1, 'int64');

  test('reads list, optional, and nested slots through the arguments', () => {
    const invocations = [
      template.bind({ args: [ident('a')], filter: undefined, value: ident('b') }),
      template.bind({ args: [ident('a'), param], filter: undefined, value: ident('b') }),
      template.bind({ args: [], filter: param, value: ident('b') }),
      template.bind({ args: [], filter: ident('c'), value: param }),
    ];
    const plain = invocations.map((invocation) =>
      holdsPlaceholder(expandInvocations(invocation), structuralDialect),
    );
    const { result, builds } = countingBuilds(() =>
      invocations.map((invocation) => holdsPlaceholder(invocation, structuralDialect)),
    );
    expect({ result, builds }).toEqual({ result: plain, builds: 0 });
    expect(plain).toEqual([false, true, true, true]);
  });
});

import { BehaviorSubject, type Observable } from 'rxjs';
import { expect, test } from 'vitest';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { Scalar } from '@noemata/table/scalar.ts';
import { createCompilerEnv } from '../../nodes/testing/create_compiler_env.ts';
import { ScopeOverlay } from '../context/scope_overlay.ts';
import { useCompiler } from './use_compiler.ts';

const cases: { name: string; expression: Expression; expected: unknown[] }[] = [
  {
    name: 'combine_latest',
    expression: { '@expr/combine_latest': [{ '@expr/get_context': 'value' }] },
    expected: [['caller'], ['updated']],
  },
  {
    name: 'concat',
    expression: { '@expr/concat': [{ '@expr/get_context': 'list' }, { '@expr/literal': [] }] },
    expected: [['caller'], ['updated']],
  },
  {
    name: 'resolve',
    expression: { '@expr/resolve': { value: { '@expr/get_context': 'value' } } },
    expected: [{ value: 'caller' }, { value: 'updated' }],
  },
  {
    name: 'scalar',
    expression: { '@expr/scalar': { '@expr/get_context': 'value' } },
    expected: ['caller', 'updated'],
  },
];

test.each(cases)(
  '$name forwards the supplied scope and preserves reactive updates',
  async ({ name, expression, expected }) => {
    const { hooks, context } = await createCompilerEnv([
      `@expr/${name}`,
      '@expr/get_context',
      '@expr/literal',
    ]);
    context.set('value', new BehaviorSubject('ambient'));
    context.set('list', new BehaviorSubject(['ambient']));
    const value = new BehaviorSubject('caller');
    const list = new BehaviorSubject(['caller']);
    const scope = new ScopeOverlay(
      context,
      new Map<string, Observable<unknown>>([
        ['value', value],
        ['list', list],
      ]),
    );
    const output: unknown[] = [];
    const result = hooks.cycle(() => useCompiler()(expression, scope));
    const subscription = result.subscribe((item) =>
      output.push(item instanceof Scalar ? item.value : item),
    );
    try {
      value.next('updated');
      list.next(['updated']);
      expect(output).toEqual(expected);
    } finally {
      subscription.unsubscribe();
      hooks.dispose();
      context.dispose();
    }
  },
);

test('compiles a literal string with an explicit context and no key', async () => {
  const { hooks, context } = await createCompilerEnv(['@expr/literal']);
  const values: string[] = [];
  const result = hooks.cycle(() => useCompiler()('hello', context));
  const subscription = result.subscribe((value) => values.push(value));
  try {
    expect(values).toEqual(['hello']);
  } finally {
    subscription.unsubscribe();
    hooks.dispose();
    context.dispose();
  }
});

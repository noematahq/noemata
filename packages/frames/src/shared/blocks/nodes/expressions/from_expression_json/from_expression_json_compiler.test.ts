import { BehaviorSubject, firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { expressionFromJSON } from './from_expression_json_compiler.ts';
import { InvalidExpressionJSONError } from './from_expression_json_errors.ts';

describe('expressionFromJSON', () => {
  test('returns an expression given as an object or as JSON text', () => {
    expect(expressionFromJSON({ '@expr/get_context': 'name' })).toEqual({
      '@expr/get_context': 'name',
    });
    expect(expressionFromJSON('{"@expr/get_context":"name"}')).toEqual({
      '@expr/get_context': 'name',
    });
  });

  test('holds no expression for null and undefined', () => {
    expect(expressionFromJSON(null)).toBeNull();
    expect(expressionFromJSON(undefined)).toBeNull();
  });

  test.each([
    ['a plain object', { name: 'x' }],
    ['a number', 42],
    ['malformed JSON text', '{"@expr/get"'],
    ['JSON text that is not an expression', '[1, 2]'],
  ])('rejects %s', (_name, value) => {
    expect(() => expressionFromJSON(value)).toThrow(InvalidExpressionJSONError);
  });
});

describe('@expr/from_expression_json', () => {
  test('runs the expression its source holds and follows a changed source', async () => {
    const { hooks, context } = await createCompilerEnv([
      '@expr/from_expression_json',
      '@expr/get_context',
      '@expr/literal',
    ]);
    const source = new BehaviorSubject<unknown>({ '@expr/get_context': 'name' });
    context.set('definition', source);
    context.set('name', new BehaviorSubject<unknown>('Ada'));

    const values: unknown[] = [];
    let result$!: Observable<unknown>;
    hooks.cycle(() => {
      result$ = useCompiler()(
        { '@expr/from_expression_json': { '@expr/get_context': 'definition' } },
        useReadableContext(),
      );
    });
    const subscription = result$.subscribe((value) => values.push(value));
    try {
      expect(await firstValueFrom(result$)).toBe('Ada');
      source.next('{"@expr/literal":"Grace"}');
      source.next(null);
      expect(values).toEqual(['Ada', 'Grace', null]);
    } finally {
      subscription.unsubscribe();
      hooks.dispose();
    }
  });

  test('passes a changed expression of the same type to its instance', async () => {
    const { env, context } = await createInstanceEnv([
      '@expr/from_expression_json',
      '@expr/get_context',
      '@expr/literal',
    ]);
    const source = new BehaviorSubject<unknown>('{"@expr/literal":"Ada"}');
    context.set('definition', source);
    // Every environment that slots derive from `env` creates instances through its registry.
    const create = vi.spyOn(env.registry, 'get');
    const instance = env.create('@expr/from_expression_json');
    instance.next({ '@expr/get_context': 'definition' });
    const values: unknown[] = [];
    instance.output$.subscribe((value) => values.push(value));
    source.next('{"@expr/literal":"Ada"}');
    source.next({ '@expr/literal': 'Grace' });

    expect({ values, created: create.mock.calls.map(([type]) => type) }).toEqual({
      values: ['Ada', 'Grace'],
      created: ['@expr/from_expression_json', '@expr/get_context', '@expr/literal'],
    });
    instance.dispose();
  });
});

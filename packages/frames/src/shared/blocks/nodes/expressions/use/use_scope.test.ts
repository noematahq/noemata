import { BehaviorSubject, firstValueFrom, of } from 'rxjs';
import { expect, test } from 'vitest';
import { ExpressionRegistryContext } from '../../../runtime/expression_registry_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import {
  createTemplateRegistry,
  TemplateRegistryContext,
} from '../../../../templates/template_registry.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';

test('reactive parameter updates reuse the body scope and dispose it with its owner', async () => {
  const { hooks, context } = await createCompilerEnv([
    '@expr/use',
    '@expr/context',
    '@expr/raw',
    '@expr/literal',
  ]);
  const registry = await firstValueFrom(
    await firstValueFrom(context.get(ExpressionRegistryContext)),
  );
  let active = 0;
  let created = 0;
  registry.unregister('@expr/_fn');
  registry.registerValue(
    '@expr/_fn',
    class extends ExpressionInstance {
      readonly output$ = of('ok');

      constructor(env: ExpressionEnvironment) {
        super(env);
        active++;
        created++;
      }

      next(): void {}

      dispose(): void {
        active--;
      }
    },
  );
  context.set(
    TemplateRegistryContext,
    of(
      createTemplateRegistry({
        path: '@frames/test.json',
        definition: {
          templates: {
            expressions: {
              probe: {
                partial: {
                  parameters: { type: 'object', properties: { value: { type: 'number' } } },
                  template: {
                    '@expr/_fn': { from: { '@expr/literal': null }, callback: () => null },
                  },
                },
              },
            },
          },
        },
      }),
    ),
  );
  const value = new BehaviorSubject(0);
  const result = hooks.cycle(() =>
    useCompiler()(
      {
        '@expr/use': {
          ref: '#probe',
          params: { value: { '@expr/raw': value } },
        },
      },
      context,
    ),
  );
  const subscription = result.subscribe();
  try {
    for (let i = 1; i <= 5; i++) {
      value.next(i);
    }
    expect({ active, created }).toEqual({ active: 1, created: 1 });
  } finally {
    subscription.unsubscribe();
    hooks.dispose();
    context.dispose();
  }
  expect(active).toBe(0);
});

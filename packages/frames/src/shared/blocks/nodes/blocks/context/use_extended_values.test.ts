import { firstValueFrom, of, switchAll } from 'rxjs';
import { expect, test } from 'vitest';
import { createExpressionRegistry } from '../../../registry/create_expression_registry.ts';
import { ExpressionRegistryContext } from '../../../runtime/expression_registry_context.ts';
import { createTestHooks } from '../../../runtime/hooks/hooks_test_utils.ts';
import { usePublishContext } from './use_extended_values.ts';

test('recompiles unchanged bindings when their parent context changes', async () => {
  const { hooks, context } = createTestHooks();
  const registry = createExpressionRegistry();
  await registry.get('@expr/get_context');
  context.set(ExpressionRegistryContext, of(registry));
  const first = context.createChild();
  const second = context.createChild();
  first.set('source', of('first'));
  second.set('source', of('second'));
  const extend = { value: { '@expr/get_context': 'source' } };
  try {
    const initial = hooks.cycle(() => usePublishContext(extend, { parent: first }));
    expect(await firstValueFrom(initial.get('value').pipe(switchAll()))).toBe('first');
    const replacement = hooks.cycle(() => usePublishContext(extend, { parent: second }));
    expect(await firstValueFrom(replacement.get('value').pipe(switchAll()))).toBe('second');
  } finally {
    hooks.dispose();
    first.dispose();
    second.dispose();
    context.dispose();
  }
});

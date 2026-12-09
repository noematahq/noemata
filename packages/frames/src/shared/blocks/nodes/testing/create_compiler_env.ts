import { BehaviorSubject } from 'rxjs';
import { createExpressionRegistry } from '../../registry/create_expression_registry.ts';
import { Context } from '../../runtime/context/context.ts';
import { ExpressionRegistryContext } from '../../runtime/expression_registry_context.ts';
import { BlockRuntimeZone } from '../../runtime/zone/zone.ts';
import { Hooks } from '../../runtime/hooks/hooks.ts';

export async function createCompilerEnv(types: string[]) {
  const registry = createExpressionRegistry();
  await Promise.all(types.map((t) => registry.get(t)));

  const context = new Context();
  context.set(ExpressionRegistryContext, new BehaviorSubject(registry));

  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: () => {},
  });
  const hooks = new Hooks({ id: 'test', zone, context });

  return { hooks, context, registry };
}

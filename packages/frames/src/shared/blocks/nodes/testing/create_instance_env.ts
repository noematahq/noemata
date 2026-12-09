import { BehaviorSubject } from 'rxjs';
import { createExpressionRegistry } from '../../registry/create_expression_registry.ts';
import { Context } from '../../runtime/context/context.ts';
import { compilingNodeContext } from '../../runtime/expressions/compiling_node_context.ts';
import { untrackedExecutions } from '../../runtime/expressions/execution_tracker.ts';
import {
  createExpressionEnvironment,
  type ExpressionEnvironment,
} from '../../runtime/expressions/expression_environment.ts';
import type { ExpressionInstanceClass } from '../../runtime/expressions/expression_instance.ts';
import { ExpressionRegistryContext } from '../../runtime/expression_registry_context.ts';
import type { Registry } from '../../runtime/registry.ts';
import { UpdateBatch } from '../../runtime/expressions/update_batch.ts';

/**
 * Returns an expression environment over the standard expression registry,
 * with `types` loaded, and a root `Context` that holds the registry. No hooks
 * scope or zone is involved, and executions are not tracked.
 */
export async function createInstanceEnv(types: string[]): Promise<{
  env: ExpressionEnvironment;
  context: Context;
  registry: Registry<ExpressionInstanceClass>;
}> {
  const registry = createExpressionRegistry();
  await Promise.all(types.map((type) => registry.get(type)));

  const context = new Context();
  context.set(ExpressionRegistryContext, new BehaviorSubject(registry));

  const env = createExpressionEnvironment({
    batch: new UpdateBatch(),
    context,
    registry,
    executions: untrackedExecutions,
    telemetry: compilingNodeContext('test'),
  });
  return { env, context, registry };
}

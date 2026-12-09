import { peekContext } from '../context/peek_context.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import { compilingNodeContext } from '../expressions/compiling_node_context.ts';
import { zoneExecutionTracker } from '../expressions/execution_tracker.ts';
import {
  createExpressionEnvironment,
  type ExpressionEnvironment,
} from '../expressions/expression_environment.ts';
import type { ExpressionInstanceClass } from '../expressions/expression_instance.ts';
import { ExpressionRegistryContext } from '../expression_registry_context.ts';
import type { Registry } from '../registry.ts';
import type { Hooks } from './hooks.ts';

/** Returns the expression registry `context` replays synchronously. */
export function readExpressionRegistry(
  context: ReadableContext,
): Registry<ExpressionInstanceClass> {
  const registry = peekContext(context, ExpressionRegistryContext);
  if (registry === undefined) {
    throw new Error('ExpressionRegistryContext not available in context');
  }
  return registry;
}

/**
 * Returns the expression environment of `hooks`: its context and expression
 * registry, executions tracked as tasks of its zone, and the telemetry context
 * of the node that owns the scope.
 */
export function scopeExpressionEnvironment(hooks: Hooks): ExpressionEnvironment {
  return hooks.expressionEnvironment(createScopeEnvironment);
}

function createScopeEnvironment(hooks: Hooks): ExpressionEnvironment {
  return createExpressionEnvironment({
    context: hooks.context,
    registry: hooks.expressionRegistry(readExpressionRegistry),
    executions: zoneExecutionTracker(hooks.zone),
    telemetry: compilingNodeContext(hooks.id),
    batch: hooks.batch,
  });
}

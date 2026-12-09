import type { ExpressionInstanceClass } from './expressions/expression_instance.ts';
import type { Registry } from './registry.ts';
import { createContextKey } from './context/context_key.ts';

/**
 * Context key for the expression registry. Used by `useCompiler()` to look
 * up expression instance classes from context.
 */
export const ExpressionRegistryContext =
  createContextKey<Registry<ExpressionInstanceClass>>('ExpressionRegistry');

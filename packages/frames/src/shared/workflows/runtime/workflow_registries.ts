import type { ExpressionInstanceClass } from '../../blocks/runtime/expressions/expression_instance.ts';
import type { Registry } from '../../blocks/runtime/registry.ts';
import { createExpressionRegistry } from '../../blocks/registry/create_expression_registry.ts';
import { registerEffectCompilers } from '../../effects/effect_registries.ts';
import { NODE_QUERY_TYPE } from '../../blocks/nodes/expressions/query/node_query.ts';

/** The registries a workflow run evaluates its expressions with. */
export interface WorkflowRegistries {
  compiler: Registry<ExpressionInstanceClass>;
}

/**
 * The workflow executor's compiler registry contains the standard
 * expressions, effect compilers registered for the trigger host, and the
 * workflow-only
 * `@expr/step`/`@expr/step_state`/`@expr/detect`/`@expr/alert`/`@expr/alert_retirement`/`@expr/seen`/
 * `@expr/changes_detect`/`@expr/burn_rate_evaluation`/`@expr/node_query` expressions.
 * Frame registries do not include workflow-only expression IDs.
 *
 * Build once and share across runs: registries lazy-load compiler modules on
 * first use, and sharing amortizes that across a runner's lifetime.
 */
export function createWorkflowRegistries(): WorkflowRegistries {
  const compiler = createExpressionRegistry();
  registerEffectCompilers(compiler);
  compiler.register('@expr/step', () => import('./step_compiler.ts').then((m) => () => m.default));
  compiler.register('@expr/step_state', () =>
    import('./step_state_compiler.ts').then((m) => () => m.default),
  );
  compiler.register('@expr/step_scope', () =>
    import('./step_scope_compiler.ts').then((m) => () => m.default),
  );
  compiler.register('@expr/detect', () =>
    import('../detection/detect_compiler.ts').then((m) => () => m.default),
  );
  compiler.register('@expr/alert', () =>
    import('../detection/alert_compiler.ts').then((m) => () => m.default),
  );
  compiler.register('@expr/alert_retirement', () =>
    import('../detection/alert_retirement_compiler.ts').then((m) => () => m.default),
  );
  compiler.register('@expr/alert_record', () =>
    import('../detection/alert_record_compiler.ts').then((m) => () => m.alertRecordCompiler),
  );
  compiler.register('@expr/seen', () =>
    import('../detection/seen_compiler.ts').then((m) => () => m.default),
  );
  compiler.register('@expr/value_change', () =>
    import('../detection/value_change_compiler.ts').then((m) => () => m.default),
  );
  compiler.register('@expr/changes_detect', () =>
    import('../detection/changes_compiler.ts').then((m) => () => m.default),
  );
  compiler.register('@expr/burn_rate_evaluation', () =>
    import('../detection/burn_rate_evaluation_compiler.ts').then(
      (m) => () => m.burnRateEvaluationCompiler,
    ),
  );
  compiler.register(NODE_QUERY_TYPE, () =>
    import('../../blocks/nodes/expressions/query/node_query_compiler.ts').then(
      (m) => () => m.default,
    ),
  );
  compiler.register('@expr/set_step_state', () =>
    import('./set_step_state_compiler.ts').then((m) => () => m.default),
  );
  return { compiler };
}

import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ExpressionInstanceClass } from '../runtime/expressions/expression_instance.ts';
import { Registry } from '../runtime/registry.ts';
import type { ExpressionCompilerKey } from './expression_compilers.ts';

/** Extracts all `@expr/...` keys from the Expression union. */
type ExprTypeKeys<T> = T extends Record<infer K, unknown> ? K & `@expr/${string}` : never;

type ExprKeys = ExprTypeKeys<Expression>;

/**
 * Core expression compilers share a dynamic-import target so the bundler emits
 * one preloadable chunk. File-backed compilers use separate loaders below.
 */
function exprLoader(
  key: ExpressionCompilerKey,
): () => Promise<{ default: ExpressionInstanceClass }> {
  return async () => ({
    default: (await import('./expression_compilers.ts')).expressionCompilers[key],
  });
}

const lazyLoaders = {
  '@expr/from_arrow': () =>
    import('../nodes/expressions/table_factory_expressions/from_arrow/from_arrow_compiler.ts'),
  '@expr/from_csv': () =>
    import('../nodes/expressions/table_factory_expressions/from_csv/from_csv_compiler.ts'),
} as const satisfies Partial<Record<ExprKeys, () => Promise<{ default: ExpressionInstanceClass }>>>;

export const LAZY_EXPRESSION_TYPES: ReadonlySet<string> = new Set(Object.keys(lazyLoaders));

/**
 * Creates a `Registry<ExpressionInstanceClass>` with loaders for all known
 * expression types, or for the types in `only`. Registration is type-safe:
 * listed keys belong to the `Expression` union. HTTP/assertion effects belong to trigger hosts; secret resolution remains unimplemented.
 */
export function createExpressionRegistry(
  only?: ReadonlySet<string>,
): Registry<ExpressionInstanceClass> {
  const registry = new Registry<ExpressionInstanceClass>();

  const exprKeys: ExprKeys[] = [
    '@expr/autocomplete',
    '@expr/case',
    '@expr/cel',
    '@expr/color',
    '@expr/command',
    '@expr/combine_latest',
    '@expr/concat',
    '@expr/context',
    '@expr/context_state',
    '@expr/data_table',
    '@expr/get',
    '@expr/get_context',
    '@expr/literal',
    '@expr/_fn',
    '@expr/_derive',
    '@expr/object',
    '@expr/query',
    '@expr/struct/query',
    '@expr/paired_query',
    '@expr/range_query',
    '@expr/raw',
    '@expr/resolve',
    '@expr/scalar',
    '@expr/spread',
    '@expr/pick',
    '@expr/omit',
    '@expr/state',
    '@expr/url_state',
    '@expr/local_state',
    '@expr/handlebars',
    '@expr/timerange',
    '@expr/timeseries_query',
    '@expr/unbound_query',
    '@expr/use',
    '@expr/use_lazy',
    '@expr/baseline',
    '@expr/changes',
    '@expr/densify',
    '@expr/derive',
    '@expr/merge_map',
    '@expr/map',
    '@expr/filter',
    '@expr/from_arrays',
    '@expr/from_arrow',
    '@expr/from_columns',
    '@expr/from_connectors',
    '@expr/from_csv',
    '@expr/from_expression_json',
    '@expr/from_json',
    '@expr/from_resources',
    '@expr/from_rows',
    '@expr/from_secrets',
    '@expr/from_settings',
    '@expr/from_templates',
    '@expr/from_view_measures',
    '@expr/from_view_tables',
    '@expr/from_workflows',
    '@expr/unnest',
    '@expr/nest',
    '@expr/grouping_set',
    '@expr/json_parse',
    '@expr/pipeline',
    '@expr/empty_table',
    '@expr/workflow_state',
  ];
  // Operator-only vocabulary: not in the `Expression` union (no standalone
  // form), registered so a generic operator slot that invokes it reports the
  // pointed misuse error instead of an unknown-type failure.
  const operatorOnlyKeys = ['@expr/set_context', '@expr/set_workflow_state'] as const;

  for (const key of [...exprKeys, ...operatorOnlyKeys]) {
    if (only !== undefined && !only.has(key)) {
      continue;
    }
    const loader =
      key in lazyLoaders
        ? lazyLoaders[key as keyof typeof lazyLoaders]
        : exprLoader(key as ExpressionCompilerKey);
    registry.register(key, async () => {
      const mod = await loader();
      return () => mod.default;
    });
  }

  return registry;
}

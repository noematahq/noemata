import type { Observable } from 'rxjs';
import { stringify } from '@noemata/std/stringify.ts';
import type { Table } from '@noemata/table/table.ts';
import type { AnyQueryInputValue } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import { useFrameRuntimeOf } from '../../../runtime/db_runtime_context.ts';
import { getCurrentHooks } from '../../../runtime/hooks/hooks_context.ts';
import { scopeExpressionEnvironment } from '../../../runtime/hooks/scope_expression_environment.ts';
import type { AuthoredStructuredQueryNode } from './authored_structured_query_node.ts';
import { documentQueryNode } from './document_query_definition.ts';
import type { QueryExpressionType } from './lower_query_expression.ts';
import { QueryPipeline, type PlannedQuery } from './query_pipeline.ts';
import type { ResolvedQuery } from './resolve_query_bindings.ts';
import type { StructuredQueryNode } from './structured_query_node.ts';

/*
 * The hooks run each query in a pipeline of its own, kept in a hook slot, and
 * return the stream of that query. A cycle with another query or context
 * retires the pipeline and returns another stream, so the caller's
 * subscription decides when the previous query stops, and the previous
 * stream keeps its own expressions until then.
 */

interface PipelineHookState {
  context: ReadableContext;
  query: StructuredQueryNode;
  pipeline: QueryPipeline;
}

/** Returns the pipeline of the current hook slot after passing it `query`. */
function usePipeline(query: StructuredQueryNode, context: ReadableContext): QueryPipeline {
  const hooks = getCurrentHooks();
  const slot = hooks.getHook<PipelineHookState>('query_pipeline');
  const existing = slot.state;
  if (existing !== undefined && existing.context === context && existing.query === query) {
    // Probes the ambient keys again; the query is unchanged.
    existing.pipeline.set(query);
    return existing.pipeline;
  }
  const pipeline = new QueryPipeline(scopeExpressionEnvironment(hooks).withContext(context));
  try {
    pipeline.set(query);
  } catch (error) {
    pipeline.dispose();
    throw error;
  }
  existing?.pipeline.retire();
  const state: PipelineHookState = { context, query, pipeline };
  slot.state = state;
  const cleanup = (): void => state.pipeline.dispose();
  slot.cleanup = cleanup;
  return pipeline;
}

interface AuthoredQueryHookState {
  runtime: FrameRuntime;
  type: string;
  input: AnyQueryInputValue;
  node: AuthoredStructuredQueryNode;
}

/** Returns the query node of `{ [type]: input }` for the documents of `runtime` (see {@link documentQueryNode}), kept in a hook slot. */
function useAuthoredQuery(
  runtime: FrameRuntime,
  type: QueryExpressionType,
  input: AnyQueryInputValue,
): AuthoredStructuredQueryNode {
  const slot = getCurrentHooks().getHook<AuthoredQueryHookState>('authored_query');
  const existing = slot.state;
  if (
    existing !== undefined &&
    existing.runtime === runtime &&
    existing.type === type &&
    existing.input === input
  ) {
    return existing.node;
  }
  const node = documentQueryNode(runtime.frame, type, input);
  slot.state = { runtime, type, input, node };
  return node;
}

/**
 * Resolves `query` to SQL, parameters, external tables, and query context
 * without executing it. Suspends until `context` holds a frame runtime.
 */
export function useResolvedQuery(
  query: StructuredQueryNode,
  context: ReadableContext,
): Observable<PlannedQuery> {
  useFrameRuntimeOf(context);
  return usePipeline(query, context).currentResolved$!;
}

/**
 * Executes the query expression `{ [type]: input }` with the query node of the
 * definition that the document holding `input` built, or with a node of its
 * own when no document defines it. Adds time and column presentation metadata
 * to the result. Suspends until `context` holds a frame runtime.
 */
export function useQuery(
  type: QueryExpressionType,
  input: AnyQueryInputValue,
  context: ReadableContext,
): Observable<Table> {
  const runtime = useFrameRuntimeOf(context);
  return usePipeline(useAuthoredQuery(runtime, type, input), context).current$!;
}

/**
 * Executes `query` and adds time and column presentation metadata to its
 * result. Suspends until `context` holds a frame runtime.
 */
export function useQueryNode(
  query: StructuredQueryNode,
  context: ReadableContext,
): Observable<Table> {
  useFrameRuntimeOf(context);
  return usePipeline(query, context).current$!;
}

/** Returns a stable key from a query's plan, values, and execution options. */
export function resolvedQueryKey(resolved: ResolvedQuery): string {
  return `${resolved.plan.key}\u0000${stringify(resolved.values)}\u0000${stringify({ settings: resolved.settings ?? {}, timeout: resolved.timeout, allColumns: resolved.allColumns ?? false })}`;
}

import type { FreePlaceholder } from '@noemata/sql/free_placeholders.ts';
import { Table } from '@noemata/table/table.ts';
import type { OccurrencePlan } from '../../../../db/prepared_statement.ts';
import type { QueryPlan } from '../../../../db/query_plan.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import {
  constantSource,
  type SourceStream,
} from '../../../runtime/expressions/expression_source.ts';
import type { Stages } from '../../../runtime/expressions/stages.ts';
import type { QueryExecutionOptions } from '../../../../db/query_options.ts';
import { InvalidParameterValueError, InvalidTableReferenceError } from './query_errors.ts';

/** A free placeholder of the statement and the value the context holds for its name. */
interface ResolvedLookup {
  /** The position of the placeholder's `lookup` hole in the plan's value vector. */
  position: number;
  name: string;
  value: unknown;
}

/**
 * A plan resolved against the current context. The values of the lookups
 * that the context holds land in `values`, the plan's value vector;
 * context-bound `Table` references land in `externalTables`, which the
 * in-memory planner reads first and the engine's inline-`data` mechanism
 * uploads otherwise.
 */
export interface ResolvedQuery extends QueryExecutionOptions {
  plan: QueryPlan;
  /** The value of each position of the plan's statement: the plan's own, with the lookups the context resolved. */
  values: readonly unknown[];
  /** External tables to run the plan over. */
  externalTables: Map<string, Table>;
}

/** Whether a lifted table binding came from a `from` expression or a named CTE expression. */
export type LiftedTableBinding = { from: true } | { cte: string };

/**
 * Binds the tables and parameters a statement reads from `context`. The
 * statement is planned once per set of tables, after they arrive, because a
 * statement that reads only those tables compiles to its parsed form
 * (`inlineStatement`). The result is a stage of `stages`.
 */
export function resolveQueryBindings({
  tables,
  placeholders,
  plan,
  context,
  frameRuntime,
  bindingKinds,
  stages,
}: {
  /** The names of the relations the authored statement reads. Those the context holds are bound from it. */
  tables: ReadonlySet<string>;
  /**
   * The placeholders the authored statement leaves free
   * (`QueryNodeBase.freePlaceholders`). Those the context holds are resolved
   * from it, into the plan's hole of the same name.
   */
  placeholders: readonly FreePlaceholder[];
  /**
   * Plans the statement, given the names of the tables bound from context,
   * and returns the plan with the values of this occurrence.
   */
  plan: (relations: ReadonlySet<string>) => OccurrencePlan;
  context: ReadableContext;
  frameRuntime: FrameRuntime;
  /**
   * The source of each lifted table binding, by identifier. Failed bindings
   * use this map to identify a `from` slot or CTE. An unmapped identifier is
   * an authored context key.
   */
  bindingKinds: ReadonlyMap<string, LiftedTableBinding>;
  stages: Stages;
}): SourceStream<ResolvedQuery> {
  const tableSources = [...tables]
    .filter((name) => context.has(name))
    .sort()
    .map((name) =>
      stages.map([context.value$(name)], (value): [string, Table] => {
        if (!(value instanceof Table)) {
          const binding = bindingKinds.get(name);
          throw binding === undefined
            ? new InvalidTableReferenceError(name, value, 'context')
            : 'cte' in binding
              ? new InvalidTableReferenceError(binding.cte, value, 'cte')
              : new InvalidTableReferenceError(name, value, 'from');
        }
        return [name, value];
      }),
    );
  const externalTables$: SourceStream<[string, Table][]> =
    tableSources.length === 0
      ? constantSource([])
      : stages.map(tableSources, (...entries) => entries);

  const routeParamNames = new Set(Object.keys(frameRuntime.frame.view.invocation.values.params));

  return stages.switchMap([externalTables$], (entries) => {
    const externalTables = new Map(entries);
    const occurrence = plan(new Set(entries.map(([name]) => name)));
    const planned = occurrence.plan;
    const lookupSources: SourceStream<ResolvedLookup>[] = [];
    for (const { name } of placeholders) {
      const position =
        occurrence.positions === null
          ? lookupPosition(planned, name)
          : (occurrence.positions[name] ?? -1);
      // Route params of this runtime reach a query through two channels — the
      // route's values bound into the plan (see `ViewInvocationNode`) and the
      // same name seeded into the page context. They carry the same value by
      // construction, but flow through different reactive paths, so a
      // `combineLatest` glitch during frame re-resolution (e.g. switching the
      // session a drawer shows) can make them disagree for one render and trip
      // the conflict guard in `resolvedValues`. The route's value is
      // authoritative — the plan binds it — so a bound route param is not also
      // resolved from context. Authored / internal pre-bound params (not route
      // params) still reconcile against context, so a genuine same-name collision
      // still surfaces.
      if (
        position === -1 ||
        !context.has(name) ||
        (routeParamNames.has(name) && occurrence.values[position] !== undefined)
      ) {
        continue;
      }
      lookupSources.push(
        stages.map([context.value$(name)], (value): ResolvedLookup => ({ position, name, value })),
      );
    }
    const resolved$: SourceStream<ResolvedLookup[]> =
      lookupSources.length === 0
        ? constantSource([])
        : stages.map(lookupSources, (...resolved) => resolved);
    return stages.map([resolved$], (resolved): ResolvedQuery => ({
      plan: planned,
      values: resolvedValues(occurrence.values, resolved),
      externalTables,
    }));
  });
}

/** The position of the `lookup` hole of `name` in `plan`, or -1 when the statement does not read the name. */
function lookupPosition(plan: QueryPlan, name: string): number {
  return plan.holes.findIndex((hole) => 'lookup' in hole && hole.lookup.name === name);
}

/**
 * The plan's value vector `planned` with each context-resolved value at the
 * position of its `lookup` hole; `planned` itself when no value changes it.
 *
 * A value the plan bound colliding with a context entry of the same name
 * throws: context entries and the values the compile bound share a flat
 * namespace, so a context name that happens to match an internal bound
 * name would silently hijack it. Forcing the conflict to surface keeps the
 * precedence explicit at the call site (rename one of them, or extract the
 * bound value out of the expression input).
 */
function resolvedValues(
  planned: readonly unknown[],
  resolved: readonly ResolvedLookup[],
): readonly unknown[] {
  let values: unknown[] | undefined;
  for (const { position, name, value } of resolved) {
    const bound = planned[position];
    if (!isScalar(value)) {
      throw new InvalidParameterValueError(name, value);
    }
    if (bound !== undefined) {
      // A context entry and a bound value of the same name agree when
      // their values are equal — e.g. a frame route param that both
      // auto-scopes the view (bound by the runtime's auto-WHERE) and
      // is seeded into the page context. Coalesce in that case; only a
      // genuine value disagreement is a conflict, which still surfaces so
      // the precedence stays explicit at the call site.
      //
      // TODO(frames/param-resolution): this coalescing relaxes a
      // deliberately-strict guard for *every* caller of resolveQueryBindings
      // just to reconcile a route param that legitimately arrives via two
      // channels (runtime auto-WHERE pre-bind + context seed). There may be
      // a cleaner home for this — reconcile the two channels upstream so the
      // same name never reaches here twice, or gate the coalesce behind an
      // explicit flag — rather than widening the namespace guard globally.
      if (bound !== value) {
        throw new Error(
          `Parameter "${name}" is both bound from context and pre-bound on a query input with different values. ` +
            `Rename one to avoid the conflict — context entries and pre-bound parameters share a single namespace.`,
        );
      }
      continue;
    }
    (values ??= [...planned])[position] = value;
  }
  return values ?? planned;
}

/**
 * `bigint` is a scalar here because a 64-bit column reads as one. A value taken
 * from a query result and bound to a `{name:Type}` parameter of the next query
 * — a row's count, a byte size — arrives as `bigint`, and the driver
 * stringifies it for the wire like any other number.
 */
function isScalar(value: unknown): value is string | number | boolean | bigint {
  const t = typeof value;
  return t === 'string' || t === 'number' || t === 'boolean' || t === 'bigint';
}

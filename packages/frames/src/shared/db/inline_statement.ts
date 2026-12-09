import type { AnalysisContext } from '@noemata/sql/analysis_context.ts';
import { levelReferences, type LevelReferences } from '@noemata/sql/compile/references.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { NodeKinds } from '@noemata/sql/node_kinds.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { isLiteralNode, type QueryNode } from '@noemata/sql/query_node.ts';
import { referencedTables } from '@noemata/sql/table_references.ts';
import type { LoweredParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import {
  CLUSTER_NAME,
  DEPLOYMENT_NAME,
  TIME_END,
  TIME_GRAIN,
  TIME_INTERVAL,
  TIME_RANGE,
  TIME_START,
} from './frame_runtime.ts';
import { TIME_BUCKET_COUNT } from './level_shape.ts';
import { isRollupBound } from './rollup_read_bounds.ts';
import { isWindowParameter } from './window_macro.ts';
import { tableSpecs } from './table_specs.ts';

/**
 * The scalar names every level declares besides the view's bindings: the
 * window scalars, `_time_interval`, and the deployment and cluster names.
 */
const LEVEL_SCALARS: ReadonlySet<string> = new Set([
  TIME_START,
  TIME_END,
  TIME_RANGE,
  TIME_GRAIN,
  TIME_INTERVAL,
  DEPLOYMENT_NAME,
  CLUSTER_NAME,
]);

/**
 * The statement to execute for `query` when it reads only the inline tables
 * `relations` names, and `null` otherwise: `query` parsed in statement position,
 * which renders and plans as the compile of `query` against `view` would.
 * Such a statement reads at least one
 * table, every table it reads is an inline table of `relations` that is not a
 * view table, and no level of it references a name that the level resolves
 * against the view: a view table, a scalar of the level (a view binding or a
 * window, deployment, or cluster scalar), or an aggregate of a view table. No
 * placeholder of it takes a value that the compile binds
 * ({@link readsCompiledValue}). The statement holds no text the
 * dialect cannot read, no call that names a relation in an argument, and no
 * reference to a named window. An invocation is inline
 * only when its arguments are all literals or level contexts, which add no
 * table or name to its prepared body.
 *
 * The tables and names come from the analysis of the parsed body, which the
 * body keeps. The statement of an invocation is its bound root, parsed on
 * each call, so each execution plans the statement again.
 */
export function inlineStatement(
  query: QueryNode,
  relations: ReadonlySet<string> | undefined,
  view: LoweredParameterizedViewNode,
  dialect: QueryDialect,
): QueryNode | null {
  if (relations === undefined) {
    return null;
  }
  const invocation = QueryInvocationNode.is(query) ? query : null;
  if (invocation !== null && !bindsValuesOnly(invocation)) {
    return null;
  }
  const parsed =
    invocation === null
      ? query.parseStatement(dialect.context)
      : invocation.prepared.parseStatement(dialect.context);
  const tables = referencedTables(parsed, dialect.context);
  if (tables.size === 0) {
    return null;
  }
  for (const table of tables) {
    if (!relations.has(table) || view.relations.has(table)) {
      return null;
    }
  }
  if (!new ViewNames(view, dialect).absent(levelReferences(parsed, dialect.context))) {
    return null;
  }
  if (readsCompiledValue(parsed, view, dialect)) {
    return null;
  }
  return invocation === null ? parsed : invocation.parseStatement(dialect.context);
}

/**
 * Whether `parsed` reads a placeholder bound by a compile against `view`:
 * a window value, a bound of a rollup read, `_time_interval`,
 * `_time_bucket_count`, or a `{ param }` view binding. Trees without
 * placeholder nodes or text leaves are not walked.
 */
function readsCompiledValue(
  parsed: QueryNode,
  view: LoweredParameterizedViewNode,
  dialect: QueryDialect,
): boolean {
  if ((parsed.kinds & (NodeKinds.placeholder | NodeKinds.text)) === 0) {
    return false;
  }
  return parsed.freePlaceholders(dialect).some(({ name }) => {
    if (
      isWindowParameter(name) ||
      isRollupBound(name) ||
      name === TIME_INTERVAL ||
      name === TIME_BUCKET_COUNT
    ) {
      return true;
    }
    const binding = view.bindings.get(name);
    return binding !== undefined && 'param' in binding;
  });
}

/** Whether every argument of `invocation` is a literal node or the context of a level context slot. */
function bindsValuesOnly(invocation: QueryInvocationNode): boolean {
  const slots = invocation.template.slotNodes;
  return invocation.arguments.every(
    (value, index) => slots[index]!.body.types === 'context' || isLiteralNode(value),
  );
}

/** The names that the levels of a statement over one view resolve against the view. */
class ViewNames {
  readonly #view: LoweredParameterizedViewNode;
  readonly #dialect: QueryDialect;
  readonly #context: AnalysisContext;

  constructor(view: LoweredParameterizedViewNode, dialect: QueryDialect) {
    this.#view = view;
    this.#dialect = dialect;
    this.#context = dialect.context;
  }

  /**
   * Whether no name that `level` and its nested levels reference resolves
   * against the view. Returns `false` for a level whose names the analysis
   * cannot list in full.
   */
  absent(level: LevelReferences): boolean {
    if (level.opaque) {
      return false;
    }
    for (const entry of level.entries) {
      if ('identifier' in entry) {
        const { identifier } = entry;
        if (typeof identifier === 'string') {
          if (this.#resolves(identifier)) {
            return false;
          }
        } else if (
          identifier.length > 0 &&
          (this.#resolves(identifier[identifier.length - 1]!) ||
            this.#resolves(identifier.join('.')))
        ) {
          return false;
        }
      } else if ('text' in entry) {
        for (const name of entry.free ?? entry.text) {
          if (this.#resolves(name)) {
            return false;
          }
        }
      } else if ('nested' in entry) {
        const nested = levelReferences(entry.nested.node, this.#context, entry.nested.environment);
        if (!this.absent(nested)) {
          return false;
        }
      } else if (
        entry.unresolved === 'relation_arguments' ||
        entry.unresolved === 'window_reference'
      ) {
        return false;
      }
    }
    return true;
  }

  /** Whether a level resolves `name` against the view. */
  #resolves(name: string): boolean {
    const view = this.#view;
    if (LEVEL_SCALARS.has(name) || view.bindings.has(name) || view.relations.has(name)) {
      return true;
    }
    return view
      .declaring(name)
      .some((alias) =>
        view.relations.get(alias)!.specs(this.#dialect, tableSpecs).base.aggregates.has(name),
      );
  }
}

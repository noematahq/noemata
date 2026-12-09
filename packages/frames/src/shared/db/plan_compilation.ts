import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryRenderContext } from '@noemata/sql/query_node.ts';
import type { LoweredParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { filteredLevelContext } from './filtered_level_context.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { LevelFilters } from './level_filters.ts';
import { LevelShape, ROOT_PLACEHOLDERS } from './level_shape.ts';
import { levelParameters, type LevelParameterValues } from './level_spec.ts';
import { CompileResources } from './compile_resources.ts';
import type { CompileRoute } from './compile_route.ts';
import { LevelWindows } from './level_windows.ts';
import { relationLevelContext } from './lower_view_relation.ts';
import type { DBResources } from './resources/db_resources.ts';
import type { InstalledResourcesNode } from './resources/installed_resources_node.ts';
import { statementLevelContext } from './statement_level_context.ts';

/** A level's shape in one compile and the values the compile binds for it. */
export interface PlannedLevel {
  readonly shape: LevelShape;
  /** See {@link levelParameters}. */
  readonly values: LevelParameterValues;
}

/**
 * A choice one compile made from the values of its contexts and of the
 * database, in the order it made them: the shape of a level, whose render
 * context is `null` for the root, the resources a discovery read for a
 * table, and the route of a level that rollups answer. A later compile that
 * makes the same choices builds the same tree (`CompileReads`).
 */
export type CompileChoice =
  | { readonly level: { readonly context: QueryRenderContext | null; readonly shape: LevelShape } }
  | {
      readonly discovered: {
        readonly table: string;
        readonly node: InstalledResourcesNode | undefined;
      };
    }
  | { readonly route: CompileRoute };

/** A relation level whose context a compile resolved, and the context it resolved to. */
interface ResolvedRelationLevel {
  /** The context the level of the relation carries. */
  readonly relation: QueryRenderContext;
  /** The context of the level that reads the table, or `null` for the root. */
  readonly reading: QueryRenderContext | null;
  readonly context: QueryRenderContext;
}

/**
 * One compile of a query against a view instance under one plan context, and
 * the values it accumulates: the parameters each level binds, the shape of
 * each level context it read, and the relation levels whose context it
 * resolved.
 */
export class PlanCompilation {
  /** The view instance the query compiles against. */
  readonly instance: ViewInstanceNode;
  /** The lowered parameterized view of {@link instance}. */
  readonly view: LoweredParameterizedViewNode;
  /** The filters of the compile, which its filtered levels apply. */
  readonly filters: LevelFilters;
  readonly root: DBQueryContext;
  /**
   * The values of the statement's own parameters (`DBQueryContext.values`),
   * the route's values, the deployment name, and the values each level the
   * compile read binds: its window and filter values and its `{ param }`
   * bindings.
   */
  readonly parameters: Record<string, unknown>;
  /** The choices the compile made, in order; see {@link CompileChoice}. */
  readonly choices: CompileChoice[] = [];
  /** The resources the compile read and skipped. */
  readonly resources = new CompileResources();
  /** The routes the compile chose, which name the bounds of each route by their order. */
  #routes = 0;
  /**
   * Whether the compile can be replayed from its {@link choices}. A compile
   * is not replayable when it resolves the context of a relation level or
   * reads context filters that the compile does not supply, because neither
   * is part of the statement definition.
   */
  #replayable = true;
  readonly #dialect: QueryDialect;
  readonly #discovered: DBResources;
  readonly #windows: LevelWindows;
  /** The relation levels whose context the compile resolved, in the order it resolved them. */
  readonly #relations: ResolvedRelationLevel[] = [];
  /** The node of each physical table the compile read, by table. */
  readonly #tables = new Map<string, InstalledResourcesNode | undefined>();
  /** The context of each nested level render context the compile read, so each read gets one context. */
  readonly #contexts = new Map<QueryRenderContext, DBQueryContext>();

  /**
   * `parameters` are the values every plan of the instance binds
   * (`ViewCompiler.parameters`), and `root` the context of the root level,
   * which the compile reads with `filters` when the level is filtered.
   */
  constructor(
    instance: ViewInstanceNode,
    dialect: QueryDialect,
    discovered: DBResources,
    parameters: Readonly<Record<string, unknown>>,
    root: DBQueryContext,
    filters: LevelFilters,
  ) {
    this.instance = instance;
    this.view = instance.lowered;
    this.filters = filters;
    this.#dialect = dialect;
    this.#discovered = discovered;
    this.root = filteredLevelContext(root, filters.list);
    this.parameters = { ...root.values, ...parameters };
    this.#windows = new LevelWindows(dialect);
  }

  /**
   * The context of the level whose render context is `level`; `null` is the
   * root level. A render context that names a statement level reads that
   * level's context from the root's {@link DBQueryContext.levels}.
   */
  context(level: QueryRenderContext | null): DBQueryContext {
    if (level === null || level === this.root) {
      return this.root;
    }
    let context = this.#contexts.get(level);
    if (context === undefined) {
      context = filteredLevelContext(statementLevelContext(level, this.root), this.filters.list);
      this.#contexts.set(level, context);
    }
    return context;
  }

  /** The node of the latest discovery of the physical table `table`, read once per compile. */
  discovered(table: string): InstalledResourcesNode | undefined {
    if (this.#tables.has(table)) {
      return this.#tables.get(table);
    }
    const node = this.#discovered(table);
    this.#tables.set(table, node);
    this.choices.push({ discovered: { table, node } });
    return node;
  }

  /** The number of routes the compile chose so far. */
  get routes(): number {
    return this.#routes;
  }

  /** Records the route of a level that rollups answer. */
  route(route: CompileRoute): void {
    this.#routes += 1;
    this.choices.push({ route });
  }

  /**
   * The shape of the level whose render context is `level` (`null` for the
   * root) that the compile read last, with the level's context; `undefined`
   * for a level the compile did not read.
   */
  levelOf(
    level: QueryRenderContext | null,
  ): { shape: LevelShape; context: DBQueryContext } | undefined {
    const { choices } = this;
    for (let index = choices.length - 1; index >= 0; index--) {
      const choice = choices[index]!;
      if ('level' in choice && choice.level.context === level) {
        return { shape: choice.level.shape, context: this.context(level) };
      }
    }
    return undefined;
  }

  /** See {@link #replayable}. */
  get replayable(): boolean {
    return this.#replayable;
  }

  /**
   * The context the level of the view table `table`'s relation that carries
   * `context` compiles under, when the level whose context is `reading`
   * reads the table (`null` for the root): the reading level's window for a
   * level that reads the window, and `context` itself otherwise. A compile
   * resolves each pair once, so every read of the level gets one context.
   */
  relationContext(
    table: string,
    context: QueryRenderContext,
    reading: QueryRenderContext | null,
  ): QueryRenderContext {
    const known = this.#relations.find(
      (entry) => entry.relation === context && entry.reading === reading,
    );
    if (known !== undefined) {
      return known.context;
    }
    const resolved = this.#relationContext(table, context, reading);
    if (resolved === undefined) {
      return context;
    }
    this.#replayable = false;
    this.#relations.push({ relation: context, reading, context: resolved });
    return resolved;
  }

  /**
   * The shape of the level whose context is `level` and its values. The root
   * level holds its window under the root's placeholder names, and a nested
   * level as {@link LevelWindows.window} decides. Adds the level's values to
   * the compile's parameters.
   */
  level(level: DBQueryContext, root: boolean): PlannedLevel {
    const planned = this.#level(root ? level : this.context(level), root);
    this.choices.push({ level: { context: root ? null : level, shape: planned.shape } });
    return planned;
  }

  #relationContext(
    table: string,
    context: QueryRenderContext,
    reading: QueryRenderContext | null,
  ): QueryRenderContext | undefined {
    const relation = this.view.relations.get(table);
    return relation === undefined
      ? undefined
      : relationLevelContext(relation.viewRelation, context, this.context(reading));
  }

  #level(level: DBQueryContext, root: boolean): PlannedLevel {
    const filters = this.#filters(level);
    const window = root ? ROOT_PLACEHOLDERS : this.#windows.window(level, filters, this.parameters);
    const shape = LevelShape.of(level, filters, window);
    const values = levelParameters(this.view, level, shape, filters);
    Object.assign(this.parameters, values.bound);
    return { shape, values };
  }

  /**
   * The filters of `level`: the compile's filters for a level that applies
   * them, and otherwise the level's own filters, which make the compile not
   * replayable.
   */
  #filters(level: DBQueryContext): LevelFilters {
    const list = level.filters;
    if (list === undefined || list.length === 0) {
      return LevelFilters.none;
    }
    if (list === this.filters.list) {
      return this.filters;
    }
    this.#replayable = false;
    return LevelFilters.of(list, this.#dialect);
  }
}

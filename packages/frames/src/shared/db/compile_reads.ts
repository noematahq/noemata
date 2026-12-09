import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryRenderContext } from '@noemata/sql/query_node.ts';
import type { CompileRoute } from './compile_route.ts';
import type { InstalledResourcesNode } from './resources/installed_resources_node.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { LevelFilters } from './level_filters.ts';
import { levelValues, windowSuffix, type LevelShape } from './level_shape.ts';
import { statementLevelContext } from './statement_level_context.ts';
import type { PlanCompilation } from './plan_compilation.ts';
import { windowParameterName } from './window_macro.ts';

/** A physical table that a compile read the discovered resources of, and the node it read. */
export interface CompileDiscovery {
  readonly table: string;
  readonly node: InstalledResourcesNode | undefined;
}

/** A level that a compile read, by its render context (`null` for the root), and the level's shape. */
export interface CompileLevel {
  readonly context: QueryRenderContext | null;
  readonly shape: LevelShape;
}

/**
 * What one compile of an instance statement read, for a compile that a
 * later compile with equal reads makes again: the shape of each level it
 * read, the discovered resources of each table it read, the route of each
 * level that rollups answer, the names of the statement's own parameters,
 * and the names of values bound by nested levels under their own suffixes.
 * The compile read no filters, and its tree reads no level-bound values
 * beyond the root values ({@link rootValues}) and the suffixed nested values
 * ({@link nested}). See `ViewCompiler.compileInstance`. The view instance and the compiler of the
 * compile are no part of it: a prepared statement keeps the instance, and its
 * shape the compiler (`PreparedShape`).
 */
export class CompileReads implements InternedHolder {
  /** The levels in the order the compile read them, the root first; none holds a filter. */
  readonly levels: readonly CompileLevel[];
  readonly discoveries: readonly CompileDiscovery[];
  /** The routes of the levels that rollups answer, in the order the compile chose them. */
  readonly routes: readonly CompileRoute[];
  /** The names of the statement's own parameters (`DBQueryContext.values`) that the compile read. */
  readonly own: ReadonlySet<string>;
  /**
   * Names used by nested levels to bind values under their own suffixes
   * (`LevelShape.valueNames` followed by the level suffix). Each occurrence
   * binds these values again ({@link nestedValues}).
   */
  readonly nested: ReadonlySet<string>;

  protected constructor(
    levels: readonly CompileLevel[],
    discoveries: readonly CompileDiscovery[],
    routes: readonly CompileRoute[],
    own: ReadonlySet<string>,
    nested: ReadonlySet<string>,
  ) {
    this.levels = levels;
    this.discoveries = discoveries;
    this.routes = routes;
    this.own = own;
    this.nested = nested;
  }

  /**
   * The reads of the compile that accumulated in `plan`, or `null` when a
   * later compile cannot make it again from them: the compile is not
   * replayable (`PlanCompilation.replayable`), it read filters, or a nested
   * level binds a value under the name of one of the statement's own
   * parameters.
   */
  static of(plan: PlanCompilation): CompileReads | null {
    if (!plan.replayable || plan.filters.list.length > 0) {
      return null;
    }
    const levels: CompileLevel[] = [];
    const discoveries: CompileDiscovery[] = [];
    let routes: CompileRoute[] | undefined;
    let nested: Set<string> | undefined;
    const own = ownNames(plan.root);
    for (const choice of plan.choices) {
      if ('discovered' in choice) {
        discoveries.push(choice.discovered);
        continue;
      }
      if ('route' in choice) {
        (routes ??= []).push(choice.route);
        continue;
      }
      const { shape } = choice.level;
      if (shape.filters.length > 0) {
        return null;
      }
      const suffix = windowSuffix(shape.window);
      if (suffix !== '') {
        for (const base of shape.valueNames) {
          const name = windowParameterName(base, suffix);
          if (own.has(name)) {
            return null;
          }
          (nested ??= new Set()).add(name);
        }
      }
      levels.push(choice.level);
    }
    return new CompileReads(
      levels,
      discoveries.length === 0 ? NO_DISCOVERIES : discoveries,
      routes ?? NO_ROUTES,
      own,
      nested ?? NO_NAMES,
    );
  }

  /** Whether a compile with these reads binds `name` as a bound of a route ({@link CompileRoute.binds}). */
  bindsRoute(name: string): boolean {
    for (const route of this.routes) {
      if (route.binds(name)) {
        return true;
      }
    }
    return false;
  }

  /**
   * The names of the values the root level binds ({@link rootLevelValues}) and
   * each occurrence binds again: those of the root level's shape
   * (`LevelShape.rootValues`), which {@link readsLevels} compares.
   */
  get rootValues(): ReadonlySet<string> {
    return this.levels[0]!.shape.rootValues;
  }

  /**
   * Whether `other` read what this compile read: levels of the same shapes
   * under the same render contexts, the same discovered resources of the
   * same tables, own parameters of the same names, and, unless `routes` is
   * `false`, the same routes (`CompileRoute.sameAs`). Shapes of levels
   * without filters and without a suffix are module constants
   * (`LevelShape.of`), which compare by identity; the shapes of nested
   * levels with a suffix compare by value (`LevelShape.equals`).
   */
  sameReads(other: CompileReads, routes: boolean = true): boolean {
    const { levels, discoveries, own } = this;
    if (
      other.levels.length !== levels.length ||
      other.discoveries.length !== discoveries.length ||
      other.routes.length !== this.routes.length ||
      other.own.size !== own.size ||
      other.nested.size !== this.nested.size
    ) {
      return false;
    }
    if (routes) {
      for (let index = 0; index < this.routes.length; index++) {
        if (!this.routes[index]!.sameAs(other.routes[index]!)) {
          return false;
        }
      }
    }
    for (let index = 0; index < levels.length; index++) {
      const level = levels[index]!;
      const theirs = other.levels[index]!;
      if (level.context !== theirs.context || !level.shape.equals(theirs.shape)) {
        return false;
      }
    }
    for (let index = 0; index < discoveries.length; index++) {
      const discovery = discoveries[index]!;
      const theirs = other.discoveries[index]!;
      if (discovery.table !== theirs.table || discovery.node !== theirs.node) {
        return false;
      }
    }
    for (const name of other.own) {
      if (!own.has(name)) {
        return false;
      }
    }
    return true;
  }

  /** Whether `root` holds values for exactly the names in {@link own}. */
  readsOwn(root: DBQueryContext): boolean {
    const values = root.values;
    if (values === undefined) {
      return this.own.size === 0;
    }
    let count = 0;
    for (const name in values) {
      if (!this.own.has(name)) {
        return false;
      }
      count += 1;
    }
    return count === this.own.size;
  }

  /**
   * Whether a compile under the root context `root` reads levels of the
   * shapes read by this compile: the root shape; unsuffixed nested shapes
   * using root values (`LevelWindows.window`); and suffixed nested shapes
   * whose levels sharing a suffix have equal values ({@link nestedValues}).
   */
  readsLevels(root: DBQueryContext): boolean {
    let rootValues: Readonly<Record<string, unknown>> | undefined;
    for (const { context, shape } of this.levels) {
      if (context === null) {
        if (!unfiltered(root) || !shape.readsUnfiltered(root, true)) {
          return false;
        }
        continue;
      }
      const level = statementLevelContext(context, root);
      if (!unfiltered(level) || !shape.readsUnfiltered(level, false)) {
        return false;
      }
      if (windowSuffix(shape.window) !== '') {
        continue;
      }
      rootValues ??= rootLevelValues(root);
      const values = levelValues(level, LevelFilters.none, level.timerange === undefined);
      for (const name in values) {
        if (rootValues[name] !== values[name]) {
          return false;
        }
      }
    }
    return this.nested.size === 0 || this.nestedValues(root) !== null;
  }

  /**
   * Returns the values bound by suffixed nested levels under `root`, keyed
   * by {@link nested}. Returns `null` if levels sharing a suffix have
   * different values. Each level's values come from its context in
   * `DBQueryContext.levels`.
   */
  nestedValues(root: DBQueryContext): Readonly<Record<string, unknown>> | null {
    const bound: Record<string, unknown> = {};
    for (const { context, shape } of this.levels) {
      if (context === null) {
        continue;
      }
      const suffix = windowSuffix(shape.window);
      if (suffix === '') {
        continue;
      }
      const level = statementLevelContext(context, root);
      const values = levelValues(level, LevelFilters.none, 'literals' in shape.window);
      for (const base in values) {
        const name = windowParameterName(base, suffix);
        const value = values[base];
        if (!Object.hasOwn(bound, name)) {
          bound[name] = value;
        } else if (bound[name] !== value) {
          return null;
        }
      }
    }
    return bound;
  }

  /**
   * Passes the discovered resources to `mark`. The level shapes hold no
   * filter, so they hold no node.
   */
  markInterned(mark: InternedMark): void {
    for (const { node } of this.discoveries) {
      if (node !== undefined) {
        mark.node(node);
      }
    }
  }
}

/**
 * The window and bucket interval values that the root level binds under
 * `root`, using their names in `ROOT_PLACEHOLDERS`.
 */
export function rootLevelValues(root: DBQueryContext): Readonly<Record<string, unknown>> {
  return levelValues(root, LevelFilters.none, false);
}

/** The names of the statement's own parameters in `context`. */
function ownNames(context: DBQueryContext): ReadonlySet<string> {
  return context.values === undefined ? NO_NAMES : new Set(Object.keys(context.values));
}

const NO_NAMES: ReadonlySet<string> = new Set();

const NO_DISCOVERIES: readonly CompileDiscovery[] = [];

const NO_ROUTES: readonly CompileRoute[] = [];

/** Whether `context` holds no filter. */
function unfiltered(context: DBQueryContext): boolean {
  return context.filters === undefined || context.filters.length === 0;
}

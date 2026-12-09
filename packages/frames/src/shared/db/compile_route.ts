import type { RollupEdges } from '@noemata/db/resources/resource_use.ts';
import type { QueryRenderContext } from '@noemata/sql/query_node.ts';
import { bucketIntervalFrom } from '@noemata/std/timerange/timerange_utils.ts';
import type { InstalledRollup } from '@noemata/db/resources/installed_resources.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { edgesOfIndex, RollupRouteBounds } from './resources/rollup_eligibility.ts';
import { chooseRollupRoute, RAW_ROUTE, type RollupRouteKey } from './resources/rollup_route.ts';
import type { RollupBoundNames } from './rollup_read_bounds.ts';
import { statementLevelContext } from './statement_level_context.ts';
import { effectiveTimerange } from './window_macro.ts';

/**
 * The route a compile chose for one level that rollups answer: the level's
 * table alias and render context (`null` for the root), the installed
 * rollups that match the level, in the order the choice read them, and the
 * key of the chosen route (`chooseRollupRoute`). A later compile under
 * another context makes the same choice when {@link holds} returns `true`.
 *
 * {@link bounds} holds the window and the whole buckets of the last choice,
 * which the next occurrence of a prepared statement binds under
 * {@link names}. The prepared statements of every instance statement whose
 * compile shares a kept statement share the route and its bounds.
 * `InstanceStatement.plan` calls `ViewCompiler.rereads`, which writes the
 * bounds, and `PreparedStatement.occurrence`, which reads them, without an
 * await in between, and nothing else reads them.
 */
export class CompileRoute {
  readonly alias: string;
  readonly context: QueryRenderContext | null;
  readonly candidates: readonly InstalledRollup[];
  /** Whether the level reads its window: it has a time range and reads it through placeholders. */
  readonly windowed: boolean;
  /** The names of the placeholders that hold the whole buckets of the level. */
  readonly names: RollupBoundNames;
  /**
   * The bounds of the last choice ({@link choose}, {@link holds}): a scratch
   * object that the occurrence planned right after the choice reads, and
   * that nothing else may read. See the class comment.
   */
  readonly bounds = new RollupRouteBounds();
  #key: RollupRouteKey = RAW_ROUTE;

  constructor(
    alias: string,
    context: QueryRenderContext | null,
    candidates: readonly InstalledRollup[],
    windowed: boolean,
    names: RollupBoundNames,
  ) {
    this.alias = alias;
    this.context = context;
    this.candidates = candidates;
    this.windowed = windowed;
    this.names = names;
  }

  /** The key of the route the compile chose; see {@link choose}. */
  get key(): RollupRouteKey {
    return this.#key;
  }

  /** The window ends of the chosen route that read raw rows, or `null` for the raw route. */
  get edges(): RollupEdges | null {
    const key = this.#key;
    return key === RAW_ROUTE ? null : edgesOfIndex(key % 4);
  }

  /** The index of the chosen candidate, or `-1` for the raw route. */
  get index(): number {
    const key = this.#key;
    return key === RAW_ROUTE ? -1 : Math.floor(key / 4);
  }

  /**
   * Chooses the route of the level under `level`, the level's context, at
   * `nowMs`, as the route of this compile. Writes {@link bounds}.
   */
  choose(level: DBQueryContext, nowMs: number): RollupRouteKey {
    this.#key = this.#route(level, nowMs);
    return this.#key;
  }

  /**
   * Whether the level under the root context `root` at `nowMs` takes the
   * route this compile chose. Writes {@link bounds} and allocates nothing
   * for a root level.
   */
  holds(root: DBQueryContext, nowMs: number): boolean {
    const { context } = this;
    const level = context === null ? root : statementLevelContext(context, root);
    return this.#route(level, nowMs) === this.#key;
  }

  /**
   * Whether `other` is a route of the same level with the same candidates
   * and key.
   */
  sameAs(other: CompileRoute): boolean {
    if (
      other.alias !== this.alias ||
      other.context !== this.context ||
      other.#key !== this.#key ||
      other.windowed !== this.windowed ||
      other.candidates.length !== this.candidates.length
    ) {
      return false;
    }
    for (let index = 0; index < this.candidates.length; index++) {
      if (other.candidates[index] !== this.candidates[index]) {
        return false;
      }
    }
    return true;
  }

  /** The value of the bound placeholder `name` under {@link bounds}, or `undefined` for another name. */
  value(name: string): number | undefined {
    return this.names.value(name, this.bounds);
  }

  /** Whether the chosen route reads the placeholder `name` of {@link names}. */
  binds(name: string): boolean {
    const edges = this.edges;
    if (edges === null) {
      return false;
    }
    return (
      (name === this.names.start && (edges === 'start' || edges === 'both')) ||
      (name === this.names.end && (edges === 'end' || edges === 'both'))
    );
  }

  /** Copies the bounds of `other`, a route of the same level and key. */
  adopt(other: CompileRoute): void {
    const { bounds } = this;
    bounds.windowStart = other.bounds.windowStart;
    bounds.windowEnd = other.bounds.windowEnd;
    bounds.coveredStart = other.bounds.coveredStart;
    bounds.coveredEnd = other.bounds.coveredEnd;
  }

  #route(level: DBQueryContext, nowMs: number): RollupRouteKey {
    const window = this.windowed ? (effectiveTimerange(level) ?? null) : null;
    return chooseRollupRoute(
      this.candidates,
      window,
      bucketIntervalFrom(level) ?? null,
      nowMs,
      this.bounds,
    );
  }
}

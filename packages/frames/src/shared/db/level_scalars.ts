import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { ViewBindingSpec, ViewSpec } from '@noemata/sql/compile/view_spec.ts';
import { viewBinding } from '@noemata/sql/compile/view_spec.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { q, type QueryExpressionNode, type QueryBuilder } from '@noemata/sql/query_node.ts';
import type {
  LoweredParameterizedViewNode,
  ViewBinding,
} from '../view/model/parameterized_view_node.ts';
import { bindingScalars } from './build_view_spec.ts';
import {
  CLUSTER_NAME,
  DEPLOYMENT_NAME,
  TIME_END,
  TIME_GRAIN,
  TIME_INTERVAL,
  TIME_RANGE,
  TIME_START,
} from './frame_runtime.ts';
import type { LevelShape } from './level_shape.ts';
import { windowValues } from './level_shape.ts';
import { windowPlaceholder } from './window_macro.ts';

/**
 * The window scalars a level declares: the name, and whether only a context
 * with a time range declares the scalar.
 */
const WINDOW_SCALARS: readonly (readonly [name: string, bounded: boolean])[] = [
  [TIME_START, false],
  [TIME_END, false],
  [TIME_RANGE, true],
  [TIME_GRAIN, true],
];

/**
 * The window scalars of a level without a time range, `_time_start` and
 * `_time_end`, as the literals of their unbounded values. Only a level
 * without a time range reads its window scalars as literals.
 */
const UNBOUNDED_VALUES = windowValues({});
const UNBOUNDED_LITERALS: ReadonlyMap<string, QueryExpressionNode> = new Map([
  [TIME_START, q.cached.number(UNBOUNDED_VALUES[TIME_START]!)],
  [TIME_END, q.cached.number(UNBOUNDED_VALUES[TIME_END]!)],
]);

type LevelScalarNodes = Pick<ViewSpec, 'scalars' | 'aggregating' | 'hidden'>;

/**
 * The top-level scalars of the levels over a lowered view in one dialect.
 * Every level spec over the view reads the same nodes: the scalars of the
 * view's bindings, the `_deployment_name` and `_cluster_name` placeholders,
 * the window scalars of each window mode, and the `_time_interval`
 * placeholder. A nested level names the placeholders with its suffix
 * (`LevelParameters`).
 */
export class LevelScalars implements InternedHolder {
  readonly #bindings: ReadonlyMap<string, ViewBinding>;
  readonly #view: LevelScalarNodes;
  /** The `_deployment_name` and `_cluster_name` placeholders. */
  readonly #deployment: ReadonlyMap<string, ViewBindingSpec>;
  /** The window scalars of a level with literals: the unbounded constants. */
  readonly #literalWindow: ReadonlyMap<string, ViewBindingSpec>;
  /** The window scalars of a level with placeholders. */
  readonly #placeholderWindow: ReadonlyMap<string, ViewBindingSpec>;
  /** The `_time_interval` placeholder. */
  readonly #interval: ViewBindingSpec;

  constructor(view: LoweredParameterizedViewNode, dialect: QueryDialect) {
    this.#bindings = view.bindings;
    const { cached } = view;
    this.#view = bindingScalars(cached, view.bindings, dialect);
    this.#deployment = bindingScalars(
      cached,
      new Map([
        [DEPLOYMENT_NAME, { placeholder: { title: 'Deployment', type: 'string' } }],
        [CLUSTER_NAME, { placeholder: { title: 'Cluster', type: 'string' } }],
      ]),
      dialect,
    ).scalars;
    this.#literalWindow = windowScalars(
      cached,
      UNBOUNDED_LITERALS.keys(),
      (name) => UNBOUNDED_LITERALS.get(name)!,
      dialect,
    );
    this.#placeholderWindow = windowScalars(
      cached,
      WINDOW_SCALARS.map(([name]) => name),
      (name) => windowPlaceholder(cached, name),
      dialect,
    );
    this.#interval = viewBinding(
      cached,
      TIME_INTERVAL,
      windowPlaceholder(cached, TIME_INTERVAL),
      dialect,
    );
  }

  /** Passes the bindings and the scalar nodes of the view, the deployment, the windows and the interval to `mark`. */
  markInterned(mark: InternedMark): void {
    mark.value(this.#bindings);
    mark.value(this.#view);
    mark.value(this.#deployment);
    mark.value(this.#literalWindow);
    mark.value(this.#placeholderWindow);
    mark.value(this.#interval);
  }

  /**
   * The scalars, aggregating scalars and hidden names of a level of `shape`: the view's bindings,
   * the `_time_interval` placeholder under a bucket interval, the `_deployment_name` and `_cluster_name`
   * placeholders unless a binding defines the name, and the window scalars of
   * the shape's window mode. The engine binds the deployment's and the
   * cluster's names as the placeholders' values in each plan, so one spec
   * serves every deployment.
   */
  of(shape: LevelShape): LevelScalarNodes {
    const scalars = new Map(this.#view.scalars);
    const hidden = new Set(this.#view.hidden);
    if (shape.bucketUnit !== undefined) {
      scalars.set(TIME_INTERVAL, this.#interval);
      hidden.add(TIME_INTERVAL);
    }
    for (const [name, node] of this.#deployment) {
      if (!this.#bindings.has(name)) {
        scalars.set(name, node);
        hidden.add(name);
      }
    }
    const window = 'literals' in shape.window ? this.#literalWindow : this.#placeholderWindow;
    for (const [name, node] of window) {
      if (!shape.bounded && WINDOW_SCALARS.find(([scalar]) => scalar === name)![1]) {
        continue;
      }
      scalars.set(name, node);
      hidden.add(name);
    }
    return { scalars, aggregating: this.#aggregating(scalars), hidden };
  }

  /**
   * The view's aggregating bindings that `scalars`, a level's scalars, keep.
   * Only a binding aggregates, and a window scalar of the same name replaces it.
   */
  #aggregating(scalars: ReadonlyMap<string, ViewBindingSpec>): ReadonlySet<string> {
    const { aggregating, scalars: bound } = this.#view;
    let kept: Set<string> | undefined;
    for (const name of aggregating) {
      if (scalars.get(name) !== bound.get(name)) {
        kept ??= new Set(aggregating);
        kept.delete(name);
      }
    }
    return kept ?? aggregating;
  }
}

/** The window scalars `names`, each bound with `build` to the node `body` returns for its name. */
function windowScalars(
  build: QueryBuilder,
  names: Iterable<string>,
  body: (name: string) => QueryExpressionNode,
  dialect: QueryDialect,
): ReadonlyMap<string, ViewBindingSpec> {
  const scalars = new Map<string, ViewBindingSpec>();
  for (const name of names) {
    scalars.set(name, viewBinding(build, name, body(name), dialect));
  }
  return scalars;
}

/** The scalars and hidden names of a level of `shape` over `view` in `dialect`. */
export function levelScalars(
  view: LoweredParameterizedViewNode,
  shape: LevelShape,
  dialect: QueryDialect,
): LevelScalarNodes {
  return view.levelScalars(dialect, newLevelScalars).of(shape);
}

/** A new {@link LevelScalars} of `view` in `dialect`, as the view keeps it. */
function newLevelScalars(view: LoweredParameterizedViewNode, dialect: QueryDialect): LevelScalars {
  return new LevelScalars(view, dialect);
}

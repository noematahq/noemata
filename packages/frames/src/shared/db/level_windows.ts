import type { ViewSpec } from '@noemata/sql/compile/view_spec.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { LoweredParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { LevelFilters } from './level_filters.ts';
import type { LevelWindow } from './level_shape.ts';
import { LevelShape, levelValues, ROOT_LITERALS, ROOT_PLACEHOLDERS } from './level_shape.ts';
import { levelParameters, levelSpec, OWN_TABLE_SPECS } from './level_spec.ts';
import { windowParameterName } from './window_macro.ts';

/** The nested-level specs of one query and the parameters they read. */
export interface QueryLevels {
  /** Returns the spec of a nested level with context `level`. */
  levels: (level: DBQueryContext) => ViewSpec;
  /**
   * The root spec's parameters and the window parameters of every level spec
   * `levels` returned.
   */
  parameters: Readonly<Record<string, unknown>>;
}

/** The suffixes the levels of one shape took, by window index. */
interface ShapeSuffixes {
  readonly shape: LevelShape;
  readonly suffixes: string[];
}

/**
 * How the nested levels of one query hold their window and filter values. A
 * level's shape is its {@link LevelShape} with the root's placeholder names,
 * which leaves out the window bounds, the selected end, and the filters'
 * values. Each shape takes a placeholder suffix `_<n>` from a counter the
 * first time a level of that shape in the query needs one. The levels of one
 * shape that hold distinct values take a suffix per set of values, in the
 * order the compile reaches them.
 */
export class LevelWindows {
  readonly #dialect: QueryDialect;
  readonly #shapes: ShapeSuffixes[] = [];
  #next = 1;

  constructor(dialect: QueryDialect) {
    this.#dialect = dialect;
  }

  /**
   * How a nested level with context `level`, whose filters are `filters`,
   * holds its values in a query whose parameters so far are `bound`:
   *
   * - Literals for a level without a time range. Its window values are
   *   constants, so its literal spec serves every root window. Its filter
   *   values and bucket interval are placeholders under the suffix.
   * - Placeholders for a level with a time range.
   *
   * The suffix is empty when `bound` holds each of the level's placeholder
   * values under the value's own name. Otherwise it is the first suffix of
   * the level's shape under whose names `bound` holds no other value. `bound`
   * holds another value under a suffix's names when an earlier level of the
   * same shape in the query holds another window, other filter values, or
   * another bucket interval.
   */
  window(
    level: DBQueryContext,
    filters: LevelFilters,
    bound: Readonly<Record<string, unknown>>,
  ): LevelWindow {
    const literals = level.timerange === undefined;
    const values = Object.entries(levelValues(level, filters, literals));
    const window = (suffix: string): LevelWindow =>
      literals ? { literals: { suffix } } : { placeholders: { suffix } };
    const unsuffixed = literals ? ROOT_LITERALS : ROOT_PLACEHOLDERS;
    if (values.every(([name, value]) => bound[name] === value)) {
      return unsuffixed;
    }
    const suffixes = this.#suffixes(LevelShape.of(level, filters, unsuffixed));
    for (let index = 0; ; index++) {
      const suffix = (suffixes[index] ??= `_${this.#next++}`);
      const fits = values.every(([name, value]) => {
        const held = bound[windowParameterName(name, suffix)];
        return held === undefined || held === value;
      });
      if (fits) {
        return window(suffix);
      }
    }
  }

  /** The suffixes the levels of `shape` took so far. */
  #suffixes(shape: LevelShape): string[] {
    const known = this.#shapes.find((entry) => entry.shape.equals(shape));
    if (known !== undefined) {
      return known.suffixes;
    }
    const suffixes: string[] = [];
    this.#shapes.push({ shape, suffixes });
    return suffixes;
  }

  /**
   * The nested-level specs of one query over `view` whose root level reads
   * `root`. Each level's spec is the level spec of its context's shape under
   * {@link window}.
   */
  levels(view: LoweredParameterizedViewNode, root: ViewSpec): QueryLevels {
    const parameters: Record<string, unknown> = { ...root.parameters };
    const dialect = this.#dialect;
    return {
      parameters,
      levels: (level) => {
        const filters = LevelFilters.of(level.filters, dialect);
        const shape = LevelShape.of(level, filters, this.window(level, filters, parameters));
        const values = levelParameters(view, level, shape, filters);
        Object.assign(parameters, values.bound);
        return {
          ...levelSpec(view, shape, dialect, OWN_TABLE_SPECS),
          parameters: values.read,
          levelContext: values.context,
        };
      },
    };
  }
}

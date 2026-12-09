import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import { isQueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import { q, type QueryContextFilter, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { QueryParser } from '@noemata/sql/query_parser.ts';
import type { QueryRenderer } from '@noemata/sql/query_renderer.ts';
import { FilterSkeleton, type FilterValues } from './filter_skeleton.ts';
import type { DBQueryFilter } from './frame_runtime.ts';
import { NO_FILTERS } from './view_compile_options.ts';

/** A context filter as a level reads it. */
export interface LevelFilter {
  /** The view tables the filter applies to; every table when `undefined`. */
  readonly tables: readonly string[] | undefined;
  /** The filter's predicate with a placeholder in place of each value (`FilterSkeleton`). */
  readonly predicate: QueryExpressionNode;
  /**
   * What a level shape compares the filter by: the SQL text of
   * {@link predicate} when the text binds no value, and otherwise the
   * predicate.
   */
  readonly key: string | QueryExpressionNode;
}

/** A list of context filters read for a dialect. */
interface FiltersReading {
  readonly filters: readonly LevelFilter[];
  /** The value of each placeholder of each filter's skeleton, by base name. */
  readonly values: FilterValues;
}

const NO_READING: FiltersReading = Object.freeze({
  filters: Object.freeze<LevelFilter[]>([]),
  values: Object.freeze<FilterValues>({}),
});

/** The dialect that reads a list at its first read, and the reading after it. */
type FiltersState =
  { readonly unread: QueryParser & QueryRenderer } | { readonly read: FiltersReading };

/**
 * The predicate of a context filter, parsed for `dialect` with `q.uncached`.
 * A page or a run supplies the filter, and an interning table doesn't store
 * its text or its nodes.
 */
function filterPredicate(
  expression: QueryContextFilter['expression'],
  dialect: QueryParser,
): QueryExpressionNode {
  if (typeof expression === 'string') {
    return dialect.parseExpressionOrRaw(q.uncached, expression);
  }
  if (isQueryFragmentObject(expression)) {
    return Object.keys(expression.parameters ?? {}).length === 0
      ? dialect.parseExpressionOrRaw(q.uncached, expression.sql)
      : q.uncached.syntax.expression(expression).parse(dialect.context);
  }
  // A query node keeps its `q.uncached.param` values, which a parse of its text would lose.
  return expression.parse(dialect.context);
}

/** The filter at `index` of a context's filters as a level of `dialect` reads it, and its values. */
function readFilter(
  { expression, tables }: DBQueryFilter,
  index: number,
  dialect: QueryParser & QueryRenderer,
): { filter: LevelFilter; values: FilterValues } {
  const parsed = filterPredicate(expression, dialect);
  const skeleton = new FilterSkeleton(parsed, dialect);
  const values = skeleton.values(index);
  const text = skeleton.text(index);
  if (text !== undefined) {
    // The skeleton is the parse of its text, which is also its key.
    const predicate = dialect.parseExpressionOrRaw(q.uncached, text);
    return { filter: { tables, predicate, key: text }, values };
  }
  const { sql, parameters } = dialect.render(parsed);
  const bindsValue = parameters !== undefined && Object.keys(parameters).length > 0;
  return { filter: { tables, predicate: parsed, key: bindsValue ? parsed : sql }, values };
}

function readFilters(
  list: readonly DBQueryFilter[],
  dialect: QueryParser & QueryRenderer,
): FiltersReading {
  const read = list.map((filter, index) => readFilter(filter, index, dialect));
  return {
    filters: read.map(({ filter }) => filter),
    values: Object.assign({}, ...read.map(({ values }) => values)),
  };
}

/**
 * The filters of a level context and their reading for one dialect: each
 * filter's {@link LevelFilter} and the values of its placeholders. The first
 * read parses the list, and later reads return the same reading.
 * `ViewCompiler.planCompilation` creates one object for the filters of a
 * compile's options, which every filtered level of the compile reads. A kept
 * compile holds the object (`ViewCompileInputs.filters`) and passes it to the
 * plan of each replay.
 */
export class LevelFilters implements InternedHolder {
  /** The filters of a context without any. */
  static readonly none = new LevelFilters(NO_FILTERS, { read: NO_READING });

  /** The filters as the context holds them. */
  readonly list: readonly DBQueryFilter[];
  #state: FiltersState;

  private constructor(list: readonly DBQueryFilter[], state: FiltersState) {
    this.list = list;
    this.#state = state;
  }

  /** The filters `list` of a level context, which `dialect` reads; {@link none} for an empty list. */
  static of(
    list: readonly DBQueryFilter[] | undefined,
    dialect: QueryParser & QueryRenderer,
  ): LevelFilters {
    return list === undefined || list.length === 0
      ? LevelFilters.none
      : new LevelFilters(list, { unread: dialect });
  }

  /** Each filter of {@link list} as a level reads it, in the order of the list. */
  get filters(): readonly LevelFilter[] {
    return this.#reading().filters;
  }

  /** The value of each placeholder of the filters' skeletons, by base name. */
  get values(): FilterValues {
    return this.#reading().values;
  }

  /**
   * Passes the filters, whose expression can be a query node, and the
   * predicates of a reading to `mark`.
   */
  markInterned(mark: InternedMark): void {
    mark.value(this.list);
    const state = this.#state;
    if ('read' in state) {
      for (const { predicate } of state.read.filters) {
        mark.node(predicate);
      }
    }
  }

  #reading(): FiltersReading {
    const state = this.#state;
    if ('read' in state) {
      return state.read;
    }
    const read = readFilters(this.list, state.unread);
    this.#state = { read };
    return read;
  }
}

import { NodeRead } from '@noemata/sql/node_read.ts';
import {
  q,
  type QueryExpressionNode,
  type QueryLiteralNode,
  type QueryNode,
  type QueryParamType,
} from '@noemata/sql/query_node.ts';
import { NodeContext } from '@noemata/sql/node_context.ts';
import {
  mapChildrenIn,
  rewriteRead,
  type EnvironmentRewrite,
} from '@noemata/sql/template_rewrite.ts';
import type { QueryRenderer } from '@noemata/sql/query_renderer.ts';

/** The name of the value of hole `hole` of the filter at `filter` in a context's filters. */
function filterParameterBase(filter: number, hole: number): string {
  return `_filter_${filter}_${hole}`;
}

/** The values of the placeholders of filter skeletons, by base name. */
export type FilterValues = Readonly<Record<string, string | number | boolean>>;

/** A value leaf of a filter predicate and the type of its placeholder. */
interface FilterHole {
  readonly leaf: QueryExpressionNode;
  readonly value: string | number | boolean;
  readonly type: QueryParamType;
}

/** The comparison operators whose string literal operand is a filter value. */
const COMPARISONS = new Set([
  'equal',
  'not_equal',
  'less_than',
  'less_than_or_equal',
  'greater_than',
  'greater_than_or_equal',
]);

/** The string value of `node` when it is a string literal. */
function stringLiteral(node: QueryExpressionNode): string | undefined {
  if (node.kind !== 'literal') {
    return undefined;
  }
  const { body } = node as QueryLiteralNode;
  return 'string' in body ? body.string.value : undefined;
}

/**
 * The value leaves of a parsed filter predicate in walk order: each `param`
 * node with a scalar value, and each string literal compared with `=`, `!=`,
 * `<`, `<=`, `>`, or `>=`, listed by `IN`, or matched by `LIKE`. Other
 * literals, such as a function's arguments or a number, stay in the
 * predicate, because their position may need a constant of the literal's own
 * type. A predicate with a `param` node of another value, such as a list, has
 * no hole, because its skeleton would render that value as a parameter.
 */
function filterHoles(predicate: QueryExpressionNode): FilterHole[] {
  const holes: FilterHole[] = [];
  let opaque = false;
  const string = (read: NodeRead<QueryExpressionNode>): void => {
    const value = stringLiteral(read.node);
    if (value !== undefined) {
      holes.push({ leaf: read.node, value, type: 'string' });
    }
  };
  const visit = (read: NodeRead): void => {
    if (read.is('param')) {
      const { value: bound, type } = read.node.body;
      if (typeof bound === 'string' || typeof bound === 'number' || typeof bound === 'boolean') {
        holes.push({ leaf: read.node, value: bound, type });
      } else {
        opaque = true;
      }
      return;
    }
    if (read.is('binary') && COMPARISONS.has(Object.keys(read.node.body.operator)[0]!)) {
      string(read.field('left'));
      string(read.field('right'));
    } else if (read.is('in') && 'values' in read.node.body.source) {
      read.readList(read.node.body.source.values.expressions).forEach(string);
    } else if (read.is('like')) {
      string(read.field('pattern'));
    }
    read.children().forEach(visit);
  };
  visit(NodeRead.of(predicate));
  return opaque ? [] : holes;
}

/**
 * A parsed filter predicate with each value leaf as a placeholder (see
 * {@link filterHoles}), and the values the leaves held. The placeholders of
 * the filter at index `i` of a context's filters are named
 * `_filter_<i>_<j>`; the level that reads the context names them with its
 * suffix (`LevelParameters`). Filters that differ only by their values have
 * the same skeleton text, which a level shape lists (`LevelFilter.key`).
 */
export class FilterSkeleton {
  readonly #predicate: QueryExpressionNode;
  readonly #dialect: QueryRenderer;
  readonly #holes: readonly FilterHole[];

  constructor(predicate: QueryExpressionNode, dialect: QueryRenderer) {
    this.#predicate = predicate;
    this.#dialect = dialect;
    this.#holes = filterHoles(predicate);
  }

  /**
   * The SQL text of the predicate with placeholders in place of its values,
   * for the filter at index `filter` of a context; `undefined` when the
   * predicate holds no value leaf.
   */
  text(filter: number): string | undefined {
    if (this.#holes.length === 0) {
      return undefined;
    }
    const holes = new Map<QueryNode, QueryNode>(
      this.#holes.map(({ leaf, type }, hole) => [
        leaf,
        q.uncached.placeholder(filterParameterBase(filter, hole), type),
      ]),
    );
    // A hole in a slot value replaces the slot (see `rewriteRead`).
    const substitute: EnvironmentRewrite = (node, environment) =>
      holes.get(node) ?? mapChildrenIn(node, environment, substitute);
    // An expression reads as one node.
    const substituted = rewriteRead(this.#predicate, NodeContext.empty, substitute);
    return this.#dialect.render(substituted as QueryExpressionNode).sql;
  }

  /** The values of the predicate's placeholders, by base name, for the filter at index `filter`. */
  values(filter: number): FilterValues {
    return Object.fromEntries(
      this.#holes.map(({ value }, hole) => [filterParameterBase(filter, hole), value]),
    );
  }
}

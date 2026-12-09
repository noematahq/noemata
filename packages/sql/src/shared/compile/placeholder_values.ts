import { NodeKinds } from '../node_kinds.ts';
import { NodeRead } from '../node_read.ts';
import { visit, type VisitContext, type VisitPass } from '../node_visit.ts';
import {
  isRawText,
  type QueryExpressionNode,
  type QueryNode,
  type QueryParamNode,
  type QueryPlaceholderNode,
  type QuerySyntaxNode,
} from '../query_node.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryRenderer } from '../query_renderer.ts';
import { solePlaceholder } from '../placeholders.ts';
import { rewriteExpression } from './rewrite_expression.ts';

/** The value bound to a placeholder name, or `undefined` when nothing binds the name. */
export type PlaceholderValues = (name: string) => { value: unknown } | undefined;

/** The value `record` holds for each placeholder name, as an own property. */
export function recordValues(record: Readonly<Record<string, unknown>>): PlaceholderValues {
  return (name) => (Object.hasOwn(record, name) ? { value: record[name] } : undefined);
}

/** A leaf that holds a value or a placeholder: a parameter, a placeholder, or expression text. */
export type QueryBindableLeaf =
  QueryParamNode | QueryPlaceholderNode | QuerySyntaxNode<'expression' | 'name'>;

/**
 * Returns the literal for a bound parameter, a placeholder, or a text leaf
 * containing only one placeholder. A text leaf's own parameter value takes
 * precedence over `values`.
 * Returns `leaf` when it contains no placeholder. Returns `undefined` when
 * the placeholder has no value, the dialect cannot write its literal, or the
 * placeholder appears alongside other SQL text.
 */
export function placeholderLiteral(
  leaf: QueryBindableLeaf,
  values: PlaceholderValues,
  dialect: QueryParser & QueryRenderer,
): QueryExpressionNode | undefined {
  if (leaf.kind === 'param') {
    return dialect.placeholderLiteral(dialect.typeName(leaf.body.type), leaf.body.value);
  }
  if (leaf.kind === 'placeholder') {
    const bound = values(leaf.body.name);
    return bound === undefined
      ? undefined
      : dialect.placeholderLiteral(dialect.typeName(leaf.body.type), bound.value);
  }
  const { parameters } = leaf.body;
  const sql = leaf.text;
  const placeholders = dialect.syntaxPlaceholders(leaf.body.syntax);
  if (placeholders.length === 0) {
    return leaf;
  }
  const placeholder = solePlaceholder(sql, placeholders);
  if (placeholder === undefined) {
    return undefined;
  }
  const { name } = placeholder;
  const bound =
    parameters !== undefined && Object.hasOwn(parameters, name)
      ? { value: parameters[name] }
      : values(name);
  return bound === undefined
    ? undefined
    : dialect.placeholderLiteral(placeholder.type, bound.value);
}

/**
 * `node` with each bound parameter and placeholder, and each text leaf whose text is one
 * placeholder that `values` binds, replaced by its literal (see
 * {@link placeholderLiteral}). Other leaves stay, and `node` itself is
 * returned when no leaf changes.
 */
export function bindPlaceholders(
  node: QueryExpressionNode,
  values: PlaceholderValues,
  dialect: QueryParser & QueryRenderer,
): QueryExpressionNode {
  // A leaf holds no slot, so it reads the same outside the environment it is read in.
  return rewriteExpression(node, {
    read: ({ node: child }) =>
      isRawText(child) || child.kind === 'param' || child.kind === 'placeholder'
        ? (placeholderLiteral(child, values, dialect) ?? child)
        : undefined,
    kinds: BOUND_LEAVES,
  });
}

/** The groups of the leaves {@link bindPlaceholders} and {@link holdsPlaceholder} read. */
const BOUND_LEAVES = NodeKinds.param | NodeKinds.placeholder | NodeKinds.text;

/** What a {@link holdsPlaceholder} walk reads text with and has found. */
interface PlaceholderSearch {
  readonly parser: QueryParser;
  holds: boolean;
}

/** Stops at the first leaf with a value or a placeholder; the nodes inside a subquery are not read. */
const HOLDS_PLACEHOLDER: VisitPass<PlaceholderSearch> = {
  name: 'holdsPlaceholder',
  kinds: BOUND_LEAVES,
  enter: {
    param: found,
    placeholder: found,
    syntax: (node, context) => {
      if (context.state.parser.syntaxPlaceholders(node.body.syntax).length > 0) {
        found(node, context);
      }
    },
    select: skip,
    set_operation: skip,
    values: skip,
  },
};

function found(_node: QueryNode, context: VisitContext<PlaceholderSearch>): void {
  context.state.holds = true;
  context.stop();
}

function skip(_node: QueryNode, context: VisitContext<PlaceholderSearch>): void {
  context.skip();
}

/** Whether `node` holds a bound parameter, a placeholder, or a placeholder in a text leaf. */
export function holdsPlaceholder(
  node: QueryExpressionNode | NodeRead<QueryExpressionNode>,
  parser: QueryParser,
): boolean {
  const read = NodeRead.from(node);
  return visit(
    read.node,
    HOLDS_PLACEHOLDER,
    { parser, holds: false },
    { environment: read.environment },
  ).holds;
}

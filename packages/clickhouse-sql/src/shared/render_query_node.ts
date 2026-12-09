import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { PrintedStatement } from '@noemata/sql/ast/statement_ast_dialect.ts';
import type { ComposedStatement, StatementText } from '@noemata/sql/composed_statement.ts';
import {
  q,
  type QueryExpressionNode,
  type QueryNode,
  type QueryRenderOptions,
  type RenderedLevel,
  type RenderedQuery,
} from '@noemata/sql/query_node.ts';
import { AST_FLAG_UNREADABLE_TEXT } from './ast_flags.ts';
import { composeExpressionAST, composeStatementAST } from './compose_statement.ts';
import { printAST, printASTLevels, printASTText } from './print_ast.ts';
import { acquireScratchRegion, releaseScratchRegion } from './scratch_region.ts';

const LINE = { pretty: false };

/**
 * Renders any query node as ClickHouse SQL: composes its statement AST in
 * a scratch region and prints that. The statement is disposed before the
 * scratch region is released, so it is open on the interning tables whose
 * kept fragments it references only while it is printed. A parameter of the tree takes a
 * position and prints as `{qpN:Type}`; a placeholder without a value in the
 * tree keeps its name. The values of `options.parameters` stay beside the
 * tree and are not returned.
 *
 * A root that is not a statement returns no placeholders and no levels, and
 * a text leaf at such a root prints as written.
 */
export function renderQueryNode(
  node: QueryNode,
  options: QueryRenderOptions | undefined,
): RenderedQuery {
  const region = acquireScratchRegion();
  try {
    return renderIn(region, node, options);
  } finally {
    releaseScratchRegion(region);
  }
}

function renderIn(
  region: ASTRegion,
  node: QueryNode,
  options: QueryRenderOptions | undefined,
): RenderedQuery {
  const levels = options?.levels === true;
  using composed = composeStatementAST(
    node,
    {
      region,
      levels,
      parameters: options?.parameters,
      interning: options?.interning ?? q.process,
    },
    'named',
  );
  const marked = levels ? printASTLevels(composed.statement) : undefined;
  const rendered = renderedStatement(composed, marked ?? printAST(composed.statement, LINE));
  if (marked !== undefined) {
    const reported: RenderedLevel[] = [];
    for (const { index, offset, kind } of marked.levels) {
      reported.push({ offset, kind, context: composed.levels[index]!.context });
    }
    rendered.levels = reported;
  }
  return rendered;
}

/**
 * The SQL text of a composed statement (`QueryRenderer.print`), which does not
 * depend on the values of its parameter list: a literal slot value prints as
 * the placeholder of its position ({@link printASTText}).
 */
export function printComposedStatement(composed: ComposedStatement): StatementText {
  const printed = printASTText(composed.statement);
  const positions = { ...printed.positions };
  const { holes } = composed;
  // Text that the lexer cannot read prints a free name as written, and reads the value of its lookup hole.
  const unreadable = (composed.statement.root.flags & AST_FLAG_UNREADABLE_TEXT) !== 0;
  for (let position = 0; position < holes.length; position++) {
    const hole = holes[position]!;
    if ('text' in hole) {
      positions[hole.text.name] = position;
    } else if (unreadable && 'lookup' in hole) {
      positions[hole.lookup.name] = position;
    }
  }
  return {
    sql: printed.sql,
    placeholders: composed.statementShaped ? printed.placeholders : undefined,
    positions,
  };
}

/** The rendering of `composed` from its print `printed`. */
function renderedStatement(composed: ComposedStatement, printed: PrintedStatement): RenderedQuery {
  const parameters = boundParameters(composed, printed.parameters);
  const rendered: RenderedQuery = { sql: printed.sql };
  if (parameters !== undefined) {
    rendered.parameters = parameters;
  }
  if (composed.statementShaped && printed.placeholders !== undefined) {
    rendered.placeholders = printed.placeholders;
  }
  return rendered;
}

/**
 * The SQL of the expression `node` and its bound parameters, rendered as an
 * operand inside a statement renders it: a text leaf prints from its
 * ClickHouse parse and not as written.
 */
export function renderQueryExpressionNode(
  node: QueryExpressionNode,
): Pick<RenderedQuery, 'sql' | 'parameters'> {
  const region = acquireScratchRegion();
  try {
    using composed = composeExpressionAST(node, {
      region,
      levels: false,
      parameters: undefined,
      interning: q.process,
    });
    const printed = printAST(composed.statement, LINE);
    const parameters = boundParameters(composed, printed.parameters);
    return parameters === undefined ? { sql: printed.sql } : { sql: printed.sql, parameters };
  } finally {
    releaseScratchRegion(region);
  }
}

/**
 * The parameters that the tree holds a value for, or `undefined` when there
 * are none: the printed ones, and the values of the `text` holes of
 * `composed`, which belong to text that the lexer cannot read and the
 * printer therefore finds no placeholder in. A name of `composed.outside`
 * reads its value beside the tree.
 */
function boundParameters(
  composed: ComposedStatement,
  printed: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const { outside, holes, statement } = composed;
  let bound: Record<string, unknown> | undefined;
  for (const name in printed) {
    if (outside === undefined || !(name in outside)) {
      (bound ??= {})[name] = printed[name];
    }
  }
  for (let position = 0; position < holes.length; position++) {
    const hole = holes[position]!;
    if ('text' in hole) {
      (bound ??= {})[hole.text.name] = statement.parameters[position];
    }
  }
  return bound;
}

import type { QuerySyntaxNode } from '@noemata/sql/query_node.ts';
import type { QuerySyntax, QuerySyntaxPosition } from '@noemata/sql/query_syntax.ts';
import type { OpaqueTextFacts } from '@noemata/sql/query_parser.ts';
import { applyEdits, type Edit } from '@noemata/sql/placeholders.ts';
import { isAggregateFunction } from './aggregate_functions.ts';
import type { ClickHouseExpression } from './ast.ts';
import { expressionReferences } from './expression_references.ts';
import { facts } from './facts.ts';
import type { SyntaxTree } from './parse_error.ts';
import { scanPlaceholders } from './placeholders.ts';
import { parseSyntaxTree, readSyntaxTree, type ClickHousePositionTrees } from './syntax_trees.ts';
import { treeNodes } from './syntax_reading.ts';
import { decodeQuotedIdentifier, quoteIdentifier } from './text.ts';
import { tokens, type SQLToken } from './tokens.ts';

/** The name the syntax keeps the facts of its text under. */
const FACTS_DIALECT = 'clickhouse';

/**
 * The facts of the text of `node` for the ClickHouse dialect. Bound
 * identifier placeholders are inlined first, since the name they stand for
 * lives in the leaf's parameters, not the text; an identifier placeholder
 * left unbound makes the text unanalysable. The syntax keeps the facts of
 * its text; the facts of a leaf whose identifier values change the text are
 * computed on each call.
 */
export function clickhouseTextFacts(node: QuerySyntaxNode): OpaqueTextFacts | undefined {
  const { syntax, parameters } = node.body;
  const inlined = inlineIdentifiers(syntax.text, parameters);
  if (inlined.edits.length === 0) {
    return syntax.facts(FACTS_DIALECT, syntaxFacts);
  }
  const { position } = syntax;
  return tokenFacts(inlined.sql, position, () => parseSyntaxTree(position, inlined.sql));
}

/** A value that reads as a dotted path when inlined bare; any other name is inlined quoted. */
const IDENTIFIER_VALUE = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/;

/** Returns whether `name` is a `COLUMNS` matcher function. */
export function isColumnMatcher(name: string): boolean {
  return name.toLowerCase() === 'columns';
}

export function inlineIdentifiers(
  sql: string,
  parameters: Record<string, unknown> | undefined,
): { sql: string; parameters: Record<string, unknown> | undefined; edits: Edit[] } {
  if (parameters === undefined || !sql.includes('{')) {
    return { sql, parameters, edits: [] };
  }
  const edits: Edit[] = [];
  const consumed = new Set<string>();
  for (const placeholder of scanPlaceholders(sql)) {
    if (placeholder.type.toLowerCase() !== 'identifier' || !(placeholder.name in parameters)) {
      continue;
    }
    const value = parameters[placeholder.name];
    if (typeof value !== 'string') {
      continue;
    }
    edits.push({
      start: placeholder.start,
      end: placeholder.end,
      value: IDENTIFIER_VALUE.test(value) ? value : quoteIdentifier(value),
    });
    consumed.add(placeholder.name);
  }
  if (consumed.size === 0) {
    return { sql, parameters, edits: [] };
  }
  const residual: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(parameters)) {
    if (!consumed.has(name)) {
      residual[name] = value;
    }
  }
  return {
    sql: applyEdits(sql, edits),
    parameters: Object.keys(residual).length > 0 ? residual : undefined,
    edits,
  };
}

/**
 * The token facts of `syntax`'s text; see {@link clickhouseTextFacts}.
 * The syntax keeps them, so this runs once per syntax. The free names and
 * the tables come from the tree of the text, which is the parser's tree
 * when this read is the one parse of the syntax and a tree decoded from the
 * kept fragment otherwise (`readSyntaxTree`).
 *
 * The facts are computed on first read and not at the one parse, because a
 * compile reads the facts of few syntaxes (`syntax_readers.test.ts`).
 */
function syntaxFacts(syntax: QuerySyntax): OpaqueTextFacts | undefined {
  return tokenFacts(syntax.text, syntax.position, () => readSyntaxTree(syntax));
}

/**
 * The facts of `sql` in `position`: names and calls from its tokens, and the
 * free names and tables from the tree `tree` returns, `undefined` for text
 * that does not parse.
 */
function tokenFacts(
  sql: string,
  position: QuerySyntaxPosition,
  tree: () => SyntaxTree<unknown>,
): OpaqueTextFacts | undefined {
  if (
    scanPlaceholders(sql).some((placeholder) => placeholder.type.toLowerCase() === 'identifier')
  ) {
    return undefined;
  }
  const stream = tokens(sql);
  if (stream === null) {
    return undefined;
  }
  const names = new Set<string>();
  let selectsDynamicColumns = false;
  let callsAggregate = false;
  const text = (token: SQLToken): string =>
    token.kind === 'QuotedIdentifier' ? decodeQuotedIdentifier(token.text) : token.text;
  for (let i = 0; i < stream.length; i++) {
    const token = stream[i]!;
    if (token.kind === 'StringLiteral') {
      continue;
    }
    if (token.kind === 'Asterisk') {
      selectsDynamicColumns = true;
    }
    if (token.kind === 'BareWord') {
      if (isColumnMatcher(token.text)) {
        selectsDynamicColumns = true;
      }
      if (stream[i + 1]?.kind === 'OpeningRoundBracket' && isAggregateFunction(token.text)) {
        callsAggregate = true;
      }
    }
    names.add(text(token));
    // Rejoin a maximal `name (. name)+` run into its qualified form, starting
    // only at the head of a run.
    if (token.kind === 'Dot' || stream[i - 1]?.kind === 'Dot') {
      continue;
    }
    const parts = [text(token)];
    let j = i;
    while (
      stream[j + 1]?.kind === 'Dot' &&
      stream[j + 2] !== undefined &&
      stream[j + 2]!.kind !== 'Dot' &&
      stream[j + 2]!.kind !== 'StringLiteral'
    ) {
      parts.push(text(stream[j + 2]!));
      j += 2;
    }
    if (parts.length > 1) {
      names.add(parts.join('.'));
    }
  }
  const parsed = tree();
  return {
    names,
    free:
      position === 'expression'
        ? expressionReferences(parsed as SyntaxTree<ClickHouseExpression>)
        : undefined,
    selectsDynamicColumns,
    callsAggregate,
    tables:
      'failure' in parsed
        ? undefined
        : new Set(
            treeNodes(
              position,
              parsed.tree as ClickHousePositionTrees[QuerySyntaxPosition],
            ).flatMap((node) => facts(node).tables.map((table) => table.name)),
          ),
  };
}

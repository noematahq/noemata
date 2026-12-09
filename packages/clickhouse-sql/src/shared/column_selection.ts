import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import { astItemTag, astRecordField } from '@noemata/sql/ast/ast_items.ts';
import { AST_RECORD, astKind, astPayload } from '@noemata/sql/ast/ast_words.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { ColumnSelection } from '@noemata/sql/query_catalogs.ts';
import { AST_TAG, COLUMNS, PATTERN, STRING } from '../../artifacts/ast_tags.ts';
import { javascriptColumnMatcher } from './javascript_column_regex.ts';
import { readSyntaxFragment } from './syntax_trees.ts';
import { quoteString, stringValue } from './text.ts';

/**
 * Restricts an unqualified, untransformed COLUMNS expression while retaining
 * server-side enumeration. It reads the `columns` record of the fragment
 * that the text's syntax keeps and decodes no tree.
 */
export function columnSelection(
  expression: QueryExpressionNode | NodeRead<QueryExpressionNode>,
  names: readonly string[],
): ColumnSelection | undefined {
  const read = NodeRead.from(expression);
  if (
    !read.is('syntax') ||
    read.node.body.syntax.position !== 'expression' ||
    read.node.body.parameters !== undefined
  ) {
    return undefined;
  }
  const fragment = readSyntaxFragment(read.node.body.syntax);
  const pattern = fragment === undefined ? undefined : columnsPattern(fragment);
  if (pattern === undefined || !pattern.startsWith("'")) {
    // Named selections can fail on missing columns; encoded literal values are unresolved.
    return undefined;
  }
  const matcher = javascriptColumnMatcher(stringValue({ string: { text: pattern } }));
  const selected: string[] = [];
  for (const name of names) {
    const matches = matcher?.(name);
    if (matches === undefined) {
      return undefined;
    }
    if (matches) {
      selected.push(name);
    }
  }
  const alternatives = selected.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return {
    matches: selected,
    expression:
      selected.length === 0
        ? undefined
        : q.uncached.syntax.expression(`COLUMNS(${quoteString(`^(${alternatives.join('|')})$`)})`),
  };
}

/**
 * The text of the pattern literal of the `COLUMNS('pattern')` expression
 * that `fragment` encodes, or `undefined` for any other expression and for a
 * `COLUMNS` with a qualifier, transformers or a list of names.
 */
function columnsPattern(fragment: ASTFragment): string | undefined {
  const { region, root } = fragment;
  if (astKind(root) !== AST_RECORD) {
    return undefined;
  }
  const columns = astPayload(root);
  if (
    astItemTag(region, columns) !== AST_TAG.columns ||
    astRecordField(region, columns, COLUMNS.qualifier) !== 0 ||
    astRecordField(region, columns, COLUMNS.transformers) !== 0
  ) {
    return undefined;
  }
  const match = astPayload(astRecordField(region, columns, COLUMNS.match));
  if (astItemTag(region, match) !== AST_TAG.pattern) {
    return undefined;
  }
  const literal = astPayload(astRecordField(region, match, PATTERN.value));
  return region.text(astPayload(astRecordField(region, literal, STRING.text)));
}

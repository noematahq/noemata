import type { ASTFragment } from '../ast/ast_fragment.ts';
import type { ASTRegion } from '../ast/ast_region.ts';
import { ASTWriter } from '../ast/ast_writer.ts';
import type { StatementAST } from '../ast/statement_ast.ts';

/**
 * The statement AST of `root`, a fragment of `region`, with each name of
 * `values` bound to a position at the root, as an executed statement binds
 * its free placeholders: the value of the name is at that position. The
 * binding is a fragment of `region`; a root without values is returned as
 * it is.
 */
export function boundStatementAST(
  root: ASTFragment,
  region: ASTRegion,
  regions: readonly ASTRegion[],
  values: Readonly<Record<string, unknown>>,
): StatementAST {
  const names = Object.keys(values);
  if (names.length === 0) {
    return { root, regions, parameters: [] };
  }
  const bound = new ASTWriter(region).fragment((writer) => {
    const pairs = writer.list(names.length * 2);
    names.forEach((name, position) => {
      writer.element(pairs, position * 2, writer.string(name));
      writer.element(pairs, position * 2 + 1, writer.integer(position));
    });
    return writer.binding(root, pairs);
  }, null);
  return { root: bound, regions, parameters: names.map((name) => values[name]) };
}

import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import type { ClickHouseNode, ClickHouseSort } from './ast.ts';
import { encodeASTRoot, type ASTRootName } from './ast_encode.ts';
import { printASTFragment, type PrintASTOptions } from './print_ast.ts';
import { acquireScratchRegion, releaseScratchRegion } from './scratch_region.ts';

/**
 * Prints ClickHouse syntax trees as SQL. A tree is encoded as a fragment in
 * a scratch region and printed by the printer over fragments
 * (`print_ast.ts`), which is the one printer of the dialect.
 *
 * @module
 */

export interface PrintOptions {
  /** One clause per line, with subqueries indented. Default: one line. */
  pretty?: boolean;
}

const LINE: PrintASTOptions = { pretty: false };
const PRETTY: PrintASTOptions = { pretty: true };

/** Render a node as SQL. */
export function print(node: ClickHouseNode, options: PrintOptions = {}): string {
  return printRoot('node', node, options.pretty === true ? PRETTY : LINE);
}

/** Render one `ORDER BY` item. */
export function printSort(sort: ClickHouseSort): string {
  return printRoot('sort', sort, LINE);
}

/** The SQL of `tree`, a tree of the kind `root`: its fragment lives in a scratch region for the length of the print. */
function printRoot(root: ASTRootName, tree: object, options: PrintASTOptions): string {
  const region = acquireScratchRegion();
  try {
    return printASTFragment(encodeASTRoot(new ASTWriter(region), root, tree), options);
  } finally {
    releaseScratchRegion(region);
  }
}

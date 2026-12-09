import type { ASTFragment } from './ast_fragment.ts';
import type { ASTRegion } from './ast_region.ts';

/** A statement as the in-memory engine and the printer receive it. */
export interface StatementAST {
  /** The fragment of the statement. */
  readonly root: ASTFragment;
  /** The region of `root` and every region that a fragment reachable from `root` references. */
  readonly regions: readonly ASTRegion[];
  /** The value of each position of the statement's parameter list. */
  readonly parameters: readonly unknown[];
}

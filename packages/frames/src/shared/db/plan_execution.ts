import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';

/**
 * The statement AST of a plan for one execution (`EnginePlan.open`): its
 * root and the regions it references, which the execution reads with its
 * own values until it disposes the execution. Disposing it disposes `held`,
 * what keeps the AST readable: a hold of a kept statement, or a composition
 * and its region.
 */
export class PlanExecution implements Disposable {
  readonly #root: ASTFragment;
  readonly #regions: readonly ASTRegion[];
  readonly #held: Disposable;

  constructor(root: ASTFragment, regions: readonly ASTRegion[], held: Disposable) {
    this.#root = root;
    this.#regions = regions;
    this.#held = held;
  }

  /** The statement AST with `values` as the value of each position. */
  ast(values: readonly unknown[]): StatementAST {
    return { root: this.#root, regions: this.#regions, parameters: values };
  }

  [Symbol.dispose](): void {
    this.#held[Symbol.dispose]();
  }
}

import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { ComposedStatement } from '@noemata/sql/composed_statement.ts';
import type { ExecutionRegions } from './execution_regions.ts';

/**
 * A composition of a plan's statement in a region of the engine for one
 * execution (`CompiledPlan.open`). Disposing it disposes the composition
 * and releases the region.
 */
export class RegionComposition implements Disposable {
  readonly #composed: ComposedStatement;
  readonly #regions: ExecutionRegions;
  readonly #region: ASTRegion;

  constructor(composed: ComposedStatement, regions: ExecutionRegions, region: ASTRegion) {
    this.#composed = composed;
    this.#regions = regions;
    this.#region = region;
  }

  [Symbol.dispose](): void {
    this.#composed[Symbol.dispose]();
    this.#regions.release(this.#region);
  }
}

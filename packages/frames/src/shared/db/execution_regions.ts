import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';

/**
 * The regions that hold the statement ASTs of the plans and the executions
 * of one DB engine.
 *
 * A plan composes its statement into a region that it acquires here, and
 * releases it when it has its identity or, for a plan with a lifetime, when
 * the lifetime ends (`compiledPlan`). An execution of a closed plan acquires
 * a region and releases it when it has its result. A region ID is not given
 * out again in its realm, so a region per statement would use up the IDs;
 * these regions are reset and written again. It is not a cache: a region
 * holds fragments only between {@link acquire} and {@link release}. The list
 * of free regions grows to the greatest number of plans open at one time
 * across concurrent runs plus executions in progress, and each free region
 * keeps at most `AST_RESET_KEPT_BYTES` (256 KiB) of buffers, which
 * `ASTRegion.reset` leaves it.
 *
 * The owner disposes the instance when the engine ends, which disposes the
 * free regions; a region released after that is disposed at its release.
 * The buffers of these regions count against the shared-memory budget
 * (`astRegionBytes`) until they are disposed.
 */
export class ExecutionRegions implements Disposable {
  readonly #free: ASTRegion[] = [];
  #disposed = false;

  /** A region without fragments, whose fragments do not outlive the execution. */
  acquire(): ASTRegion {
    return this.#free.pop() ?? ASTRegion.create(false);
  }

  /**
   * Ends the execution that acquired `region`: resets the region, so every
   * fragment of it is stale, or disposes it once the instance is disposed.
   */
  release(region: ASTRegion): void {
    if (this.#disposed) {
      region[Symbol.dispose]();
      return;
    }
    region.reset();
    this.#free.push(region);
  }

  /** Disposes free regions; later releases are disposed immediately. */
  [Symbol.dispose](): void {
    this.#disposed = true;
    for (const region of this.#free.splice(0)) {
      region[Symbol.dispose]();
    }
  }
}

import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { ScratchRegionOrderError } from './scratch_region_errors.ts';

/**
 * The regions that hold the fragments of the prints and renders in
 * progress.
 *
 * A print or a render writes the fragments it prints into a region that it
 * acquires here and releases when it returns its text. A region ID is never
 * given out again, so a region per call would use up the IDs of the realm;
 * these regions are reset and written again.
 *
 * @module
 */

/**
 * The scratch regions by nesting depth: the region at index `d` serves the
 * print or render that starts while `d` others are in progress. It is not a
 * cache: a region holds fragments only between {@link acquireScratchRegion}
 * and {@link releaseScratchRegion}, which resets it. The list grows to the
 * deepest nesting the realm reaches and is never disposed. Each region
 * keeps at most 256 KiB of buffers for the next print at its depth
 * (`AST_RESET_KEPT_BYTES`, the bound of `ASTRegion.reset`).
 */
const regions: ASTRegion[] = [];
/** The number of prints and renders in progress. */
let depth = 0;

/**
 * The region of a print or a render that starts now. The caller writes its
 * fragments into it, prints them, and calls {@link releaseScratchRegion} in
 * a `finally` block before it returns.
 */
export function acquireScratchRegion(): ASTRegion {
  const region = (regions[depth] ??= ASTRegion.create(false));
  depth++;
  return region;
}

/**
 * Ends the print or render that acquired `region`: resets the region, so
 * every fragment of it is stale, and keeps at most 256 KiB of its buffers.
 * Throws `ScratchRegionOrderError` when a
 * print that started later still holds its region.
 */
export function releaseScratchRegion(region: ASTRegion): void {
  if (regions[depth - 1] !== region) {
    throw new ScratchRegionOrderError();
  }
  depth--;
  region.reset();
}

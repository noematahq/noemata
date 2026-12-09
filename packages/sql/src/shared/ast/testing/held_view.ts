import { ASTSyncError } from '../ast_errors.ts';
import type { ASTRegion } from '../ast_region.ts';
import type { ASTRegionHolder } from '../ast_region_holder.ts';
import { AST_REGION_KEPT, AST_REGION_SHARED, AST_SYNC_NONE } from '../ast_region_sync.ts';

/**
 * The view that `holder` has of the kept region `region` in the owner's
 * current state, or `null` when the holder lacks the region or holds it in
 * an earlier state. It reads the holder as a task that names the region
 * does (`ASTRegionHolder.receive`). A holder is never ahead of the owner, so
 * a view it returns is in the owner's state.
 */
export function heldView(holder: ASTRegionHolder, region: ASTRegion): ASTRegion | null {
  const flags = AST_REGION_KEPT | (region.shared ? AST_REGION_SHARED : 0);
  const state = region.disposed
    ? [0, 0, 0]
    : [region.indexCount, region.freePoint, region.writePoint];
  try {
    return holder.receive([1, region.id, flags, ...state, AST_SYNC_NONE], 0)[0]!;
  } catch (error) {
    if (ASTSyncError.is(error)) {
      return null;
    }
    throw error;
  }
}

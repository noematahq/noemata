import { astRegionBytes } from '@noemata/sql/ast/ast_region.ts';
import { boundPlanBufferBytes } from '@noemata/sql/plan/shared_in_memory_plan.ts';

/** SQL pipeline bytes covered by the shared-memory budget outside the arena segments, grouped by kind. */
export interface SQLArenaOutsideBytes {
  /** Chunk-buffer bytes of this realm's kept, run, and render AST regions. */
  astRegions: number;
  /** The encoded bound plans that the table of interned plans holds. */
  boundPlans: number;
}

/** Returns the SQL pipeline bytes covered outside the arena segments, grouped by kind. */
export function sqlArenaOutsideParts(): SQLArenaOutsideBytes {
  return {
    astRegions: astRegionBytes(true) + astRegionBytes(false),
    boundPlans: boundPlanBufferBytes(),
  };
}

/**
 * The bytes of the SQL pipeline that the shared-memory budget covers outside
 * the arena's segments: the buffers of kept AST regions and of the regions of
 * runs and renders (`astRegionBytes`), and the encoded bound plans
 * (`boundPlanBufferBytes`). Pass it as `SharedArenaOptions.outsideBytes` of
 * the arena of the SQL pool.
 */
export function sqlArenaOutsideBytes(): number {
  return astRegionBytes(true) + astRegionBytes(false) + boundPlanBufferBytes();
}

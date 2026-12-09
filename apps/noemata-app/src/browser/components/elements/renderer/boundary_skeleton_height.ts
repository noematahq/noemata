import { createContext } from 'react';

/** A direct child's first-load skeleton height supplied by an inspect boundary. */
export interface BoundarySkeletonHeight {
  /** Snapshot node id of the boundary's direct child. */
  childId: string;
  /** Skeleton height in pixels. */
  height: number;
}

/**
 * An `@element/inspectable` boundary supplies the id of its direct child and
 * its skeleton height. The height comes from a previous measurement while the
 * frame is unsettled, or from the producer's declared height. The value is
 * `null` when neither height is known. Only the matching child slot uses it.
 */
export const BoundarySkeletonHeightContext = createContext<BoundarySkeletonHeight | null>(null);

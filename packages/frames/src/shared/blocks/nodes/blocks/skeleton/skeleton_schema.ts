/**
 * Inline loading placeholder — a shimmering bar standing in for a value that
 * hasn't arrived yet. Emitted by reducers for pending content (e.g.
 * `@block/table` cells whose `defer` entry is still in flight); not an
 * authored block.
 */
interface ElementSkeletonInput {}

export type ElementSkeleton = {
  '@element/skeleton': ElementSkeletonInput;
};

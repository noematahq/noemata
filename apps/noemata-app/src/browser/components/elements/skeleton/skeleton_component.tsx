import { Skeleton } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementSkeleton } from '@noemata/frames/shared/blocks/nodes/blocks/skeleton/skeleton_schema.ts';

/**
 * Shimmer placeholder for a text-sized value that hasn't arrived yet.
 * `1em`/`em` keep it font-relative so it sits like the value it stands for.
 */
export const SkeletonComponent: ComponentElement<ElementSkeleton> = () => {
  return <Skeleton height="1em" width="60%" maxWidth="8em" />;
};

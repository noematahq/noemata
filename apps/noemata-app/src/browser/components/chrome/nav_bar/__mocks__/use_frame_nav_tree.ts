import type { FrameNavNode } from '@noemata/frames/shared/store/frame_nav_tree.ts';
import {
  findFrameNavLocation,
  presentFrameNavTree,
} from '@noemata/frames/shared/store/frame_nav_tree.ts';
import { parseFrameId } from '@noemata/frames/shared/store/frame_id.ts';
import { matchRoute } from '@noemata/frames/shared/store/route_trie.ts';
import { STORY_ROUTE_TRIE } from '../../../../testing/story_workspace.ts';
import type { FrameNavTree } from '../use_frame_nav_tree.ts';
import { STORY_NAV_NODES, storyIsNavigable, storyTitleOf } from '../nav_story_data.ts';

const NODES: FrameNavNode[] = presentFrameNavTree(STORY_NAV_NODES, {
  isNavigable: storyIsNavigable,
  labelOf: (node) => storyTitleOf(node.id) ?? node.segment,
});

/** Storybook mock: the story workspace's hierarchy, with no store or catalog. */
export function useFrameNavTree(routePath: string | null): FrameNavTree {
  const match = routePath === null ? null : matchRoute(STORY_ROUTE_TRIE, parseFrameId(routePath));
  return {
    nodes: NODES,
    childrenOf: (node) => node.children,
    location: match === null ? null : findFrameNavLocation(NODES, [], match),
    titleOf: (node) => storyTitleOf(node.id),
    iconOf: () => undefined,
    isNavigable: storyIsNavigable,
    loading: false,
  };
}

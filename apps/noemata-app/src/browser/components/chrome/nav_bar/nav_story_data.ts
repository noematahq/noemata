import type { FrameNavNode } from '@noemata/frames/shared/store/frame_nav_tree.ts';
import { buildFrameNavTree } from '@noemata/frames/shared/store/frame_nav_tree.ts';
import { STORY_FRAME_TITLES, STORY_ROUTE_TRIE } from '../../../testing/story_workspace.ts';

/**
 * The nav rail's view of the story workspace, run through the real trie and
 * nav-tree builders so the stories exercise the shipped projection rather than
 * a hand-shaped tree.
 */
export const STORY_NAV_NODES: FrameNavNode[] = buildFrameNavTree(STORY_ROUTE_TRIE);

export function storyTitleOf(id: string): string | undefined {
  return STORY_FRAME_TITLES[id];
}

/** Mirrors the real rule: routed files always, everything else if it has a title. */
export function storyIsNavigable(node: FrameNavNode): boolean {
  return node.kind === 'file' || STORY_FRAME_TITLES[node.id] !== undefined;
}

export const STORY_SERVICE_INSTANCES = [
  'checkout',
  'cart',
  'frontend',
  'payment',
  'currency',
  'shipping',
];

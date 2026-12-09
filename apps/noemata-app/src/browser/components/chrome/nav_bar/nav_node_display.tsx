import type { ReactNode } from 'react';
import { LuFileText, LuFolder, LuGitBranch, LuLayoutDashboard } from 'react-icons/lu';
import type { IconSource } from '@noemata/frames-store/icon_source.ts';
import type { FrameNavKind, FrameNavNode } from '@noemata/frames/shared/store/frame_nav_tree.ts';
import { inheritedSegmentCount } from '@noemata/frames/shared/store/route_segment.ts';
import { IconSourceGlyph } from '../../icon_source/icon_source_glyph.tsx';

const KIND_ICONS: Record<FrameNavKind, ReactNode> = {
  group: <LuFolder />,
  frame: <LuLayoutDashboard />,
  page: <LuLayoutDashboard />,
  file: <LuFileText />,
};

/**
 * Glyph for a nav node: the `icon` its page declares, otherwise a branch glyph
 * for an inherited route and a glyph per kind for any other route. The default
 * glyph also shows while the authored icon loads.
 */
export function navNodeIcon(node: Pick<FrameNavNode, 'id' | 'kind'>, icon?: IconSource): ReactNode {
  const fallback = inheritedSegmentCount(node.id) > 0 ? <LuGitBranch /> : KIND_ICONS[node.kind];
  return icon ? <IconSourceGlyph icon={icon} fallback={fallback} /> : fallback;
}

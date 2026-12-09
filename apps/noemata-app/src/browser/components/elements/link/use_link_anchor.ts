import { useMemo } from 'react';
import type {
  ResolvedHrefTarget,
  ResolvedLinkTarget,
} from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import {
  isResolvedFileTarget,
  isResolvedFrameTarget,
} from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import { buildFrameHref, useAmbientSearch } from '../../../pages/frame_detail/frame_url.ts';
import { fileHref } from '../../../pages/workspace/file_href.ts';
import { isExternalHref } from './external_href.ts';

/**
 * The href of a resolved link target. A frame target keeps the `ambient`
 * search params, overridden by the target's own query.
 */
export function linkHref(to: ResolvedHrefTarget, ambient: Record<string, string>): string {
  return isResolvedFrameTarget(to)
    ? buildFrameHref(to.frame_id, { ...ambient, ...to.query })
    : to.url;
}

/** An anchor's `href`, and the icon after an inline link's text. */
export interface LinkAnchor {
  props: { href: string };
  icon: 'chevron' | 'external' | 'file';
}

/**
 * The {@link LinkAnchor} of a resolved link target, or `undefined` when there
 * is no target. A file target links to a URL that opens the file in the
 * editor panel; the file editor opens a plain click on it in place.
 */
export function useLinkAnchor(to: ResolvedLinkTarget | null): LinkAnchor | undefined {
  const ambient = useAmbientSearch();
  return useMemo((): LinkAnchor | undefined => {
    if (to === null) {
      return undefined;
    }
    if (isResolvedFileTarget(to)) {
      return { props: { href: fileHref(to.file) }, icon: 'file' };
    }
    const href = linkHref(to, ambient);
    return { props: { href }, icon: isExternalHref(href) ? 'external' : 'chevron' };
  }, [to, ambient]);
}

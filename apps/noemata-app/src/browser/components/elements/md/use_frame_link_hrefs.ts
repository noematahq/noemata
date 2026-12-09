import { replaceFrameLinks } from '@noemata/frames/shared/blocks/nodes/blocks/md/frame_links.ts';
import { buildFrameHref, useAmbientSearch } from '../../../pages/frame_detail/frame_url.ts';

/**
 * Returns `text` with each `frame:<frame id>` link replaced by the
 * app href of that route, carrying the current time range.
 */
export function useFrameLinkHrefs(text: string): string {
  const ambient = useAmbientSearch();
  return replaceFrameLinks(text, (instanceId) => buildFrameHref(instanceId, ambient));
}

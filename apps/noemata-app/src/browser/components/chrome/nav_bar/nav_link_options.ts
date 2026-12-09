import { getLinkPlaceholders } from '@noemata/frames/shared/store/link_target.ts';
import {
  buildFrameHrefOptions,
  type FrameLinkOptions,
} from '../../../pages/frame_detail/frame_url.ts';

/**
 * Router target for a nav node, binding only the params its own route names.
 *
 * A node below a `{Param}` segment is reachable only once that param is bound,
 * and the row already carries the binding. Passing the whole set would work but
 * would also trail every unrelated link with a query string, so it is narrowed
 * to the placeholders this id actually spells. `ambient` carries the reactive
 * timerange params from the caller's `useAmbientSearch()` so the link updates
 * when the timerange changes.
 */
export function navLinkOptions(
  id: string,
  params: Record<string, string>,
  ambient: Record<string, string>,
): FrameLinkOptions {
  const bound: Record<string, string> = {};
  for (const name of getLinkPlaceholders(id)) {
    if (params[name] !== undefined) {
      bound[name] = params[name];
    }
  }
  return buildFrameHrefOptions(id, bound, ambient);
}

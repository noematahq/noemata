import { parseEntryRef } from '@noemata/frames/shared/catalog/entry_ref.ts';
import { planId } from '@noemata/frames/shared/db/plan_id.ts';
import { inheritedHostId } from '@noemata/frames/shared/store/route_segment.ts';
import { buildFrameHref, buildRouteHref } from '../../pages/frame_detail/frame_url.ts';

/** Returns the in-app href for the query usage report for `planKey`. */
export function queryUsageHref(planKey: string): string {
  return buildRouteHref('+/manage/queries/{PlanId}', { PlanId: planId(planKey) });
}

/** The entry name of a declaration ref, `<workspace path>#<name>`, or the ref itself when it has no name. */
export function resourceRefName(ref: string): string {
  return parseEntryRef(ref)?.name ?? ref;
}

/**
 * The in-app href of a declaration's resource page,
 * `<owner>/+/manage/resources/<name>`, where the page's Enabled switch is.
 * `frameId` is the frame ID of the resources file that declares `ref`. The
 * owner is the frame above the `+` segment of `frameId`, or `frameId` itself
 * when it has none.
 */
export function resourcePageHref(frameId: string, ref: string): string {
  const owner = inheritedHostId(frameId);
  const page = `+/manage/resources/${resourceRefName(ref)}`;
  return buildFrameHref(owner === '' ? page : `${owner}/${page}`);
}

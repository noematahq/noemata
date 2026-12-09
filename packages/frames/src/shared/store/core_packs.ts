import { INHERITED_ROUTE_SEGMENT } from './route_segment.ts';

/** Pack ID of the core pack's views and templates, installed at `@frames/@core/`. */
export const CORE_PACK_ID = 'core';

/** Pack ID of the core pack's root layer of inherited routes, installed at `@frames/+/`. */
export const ROOT_LAYER_PACK_ID = INHERITED_ROUTE_SEGMENT;

/** The IDs of the packs the CLI installs in every project as part of Noemata itself. */
export const CORE_PACK_IDS: ReadonlySet<string> = new Set([CORE_PACK_ID, ROOT_LAYER_PACK_ID]);

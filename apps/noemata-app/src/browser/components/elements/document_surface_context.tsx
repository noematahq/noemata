import { createContext } from 'react';

/**
 * Whether the subtree is a **document** — a notebook, read-only or edited —
 * rather than a dashboard laid out in sized slots.
 *
 * A document flows rather than fills, so blocks that would reserve a footprint —
 * a table holding a full page's rows so paging never shrinks it — size to their
 * content instead. In a flow, reserved blank space is a hole in the page; the
 * stability it buys is a dashboard concern, where a block occupies a fixed slot.
 *
 * Layout only: prose size is authored per `@block/md` (`size`), not inferred from
 * the surface. Provided once per notebook host (the side panel's editor, the
 * `.md` route) and read at any depth, like `ElevatedSurfaceContext`.
 */
export const DocumentSurfaceContext = createContext<boolean>(false);

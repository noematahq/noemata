/**
 * The attribute `/render/@frames/$` publishes its progress on, read by an
 * out-of-process observer (`noemata screenshot`) polling the page.
 *
 * Lives in `shared/` because it is the contract between the browser surface
 * that sets it and the CLI that waits on it — two trees that would otherwise
 * each carry their own copy of the string and drift apart silently.
 *
 * It lives on `document.documentElement` rather than a node inside the tree so
 * a driver can read it before the app has mounted anything, and its absence
 * means exactly that: the render host is not up yet.
 */
export const RENDER_STATE_ATTRIBUTE = 'data-noemata-render';

/** Encoded page override seeded by the screenshot driver before app code runs. */
export const RENDER_PAGE_OVERRIDE_PROPERTY = '__NOEMATA_RENDER_PAGE_OVERRIDE__';

/** Setter installed by the render page so a reused browser can change blocks in place. */
export const RENDER_PAGE_OVERRIDE_SETTER_PROPERTY = '__NOEMATA_SET_RENDER_PAGE_OVERRIDE__';

/**
 * Id of the CLI run capturing the page, stamped on the page's spans and log
 * records as `noemata.run.id`. Rewritten when a reused document is captured
 * again.
 */
export const RENDER_RUN_ID_PROPERTY = '__NOEMATA_RENDER_RUN_ID__';

/**
 * Function the page installs when a CLI run drives it. It exports the page's
 * buffered telemetry and resolves once the export finishes, so a driver that
 * closes the browser after a capture does not drop the capture's spans.
 */
export const RENDER_FLUSH_TELEMETRY_PROPERTY = '__NOEMATA_RENDER_FLUSH_TELEMETRY__';

/** Capture context used to prevent reusing a page loaded in another launch mode. */
export const RENDER_CAPTURE_CONTEXT_PROPERTY = '__NOEMATA_RENDER_CAPTURE_CONTEXT__';

/**
 * `pending` while content is still resolving, `stable` once the render stream
 * has fallen quiet and the committed DOM is final, `error` when the route did
 * not resolve to anything renderable.
 *
 * `stable` is the only value a capture may act on. `error` exists so a driver
 * fails immediately instead of waiting out its timeout on a page that will
 * never settle.
 */
export type RenderState = 'pending' | 'stable' | 'error';

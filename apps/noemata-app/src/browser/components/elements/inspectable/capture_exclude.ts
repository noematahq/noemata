/**
 * Marks an element as UI chrome that a DOM capture must leave out — the inspect
 * shield and the node highlight, which sit inside the very wrapper
 * {@link captureNodesImage} snapshots and would otherwise print their blue
 * outline into the image. Nested boundaries mount their own, so the capture
 * matches the attribute rather than any single element.
 */
export const CAPTURE_EXCLUDE_ATTRIBUTE = 'data-capture-exclude';

/** Spread onto an overlay element to keep it out of screenshots. */
export const captureExcludeProps = { [CAPTURE_EXCLUDE_ATTRIBUTE]: '' };

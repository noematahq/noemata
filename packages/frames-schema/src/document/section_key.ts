/**
 * The grammar of a `routes.children` key: one URL segment, so appending it to a
 * route keeps that id one segment longer rather than splitting it.
 *
 * Its own module, with no imports: the page schema and the `@block/tabs` schema
 * both read it, and importing either from the other would put the page schema
 * and the block graph in a cycle.
 */
export const SECTION_KEY_PATTERN = '^[a-zA-Z0-9_][a-zA-Z0-9_-]*$';

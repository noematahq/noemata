/**
 * The key the `links` arm of `@block/tabs` files its child under.
 *
 * That arm has one child and it never swaps, so its key exists only to give the
 * subtree a stable node id — unlike the `tabs` arm, whose key is the selected
 * tab's id.
 *
 * Its own module, with no imports: the app's component reads it at runtime, and
 * importing a value out of `tabs_schema.ts` would pull the whole block schema
 * graph along with it.
 */
export const TABS_SLOT_KEY = 'slot';

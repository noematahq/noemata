import { ts } from '@noemata/tinyschema';
import { framesDocument } from '../schema_documents.ts';
import type { ExprTimerangeInput } from '../blocks/nodes/expressions/timerange/timerange_schema.ts';
import { exprTimerangeInputSchema } from '../blocks/nodes/expressions/timerange/timerange_schema.ts';

/**
 * Render settings a route carries, declared on a frame or a page. Settings are
 * **inherited down the route chain** — `FrameStore` folds every chain frame
 * root-first, then the page document when the leaf is page-served — so a pack
 * root declares a window once and everything beneath it follows, while a
 * deeper frame can still override.
 *
 * Distinct from `params` (the route contract) and `view` (the data): these are
 * how the route *renders*, and nothing here changes what the view compiles to.
 */
export interface FrameSettings {
  /**
   * Initial window for this route's `_timerange` — a relative
   * `@expr/timerange` spec (`{ from, to? }`, resolved against "now", so it
   * rolls). It seeds the URL-synced timerange the frame boundary injects, so a
   * `from`/`to` already in the URL always wins and the picker stays writable.
   * Omitted (here and anywhere up the chain) → the built-in last-15-minutes
   * window.
   */
  default_timerange?: ExprTimerangeInput;
}

export const frameSettingsSchema = ts.exact<FrameSettings>()(
  framesDocument.def(
    'FrameSettings',
    ts.object(
      // Lazy, not eager: `frame_definition.ts` pulls this module in early, and
      // dereferencing a blocks-document schema at module-body time reintroduces
      // the block/expression init-order cycle (`schema_init_order.test.ts`).
      { default_timerange: ts.lazy(() => exprTimerangeInputSchema) },
      { additionalProperties: false },
    ),
  ),
);

/**
 * Fold `settings` layers into the effective set, **nearest-wins per key**:
 * `layers` are ordered outermost-first (route chain root → leaf → page), and a
 * later layer replaces only the keys it declares.
 *
 * Merged per field rather than by spreading, for the same reason the override
 * algebra is (`merge_frame_definition.ts`): a new setting gets a deliberate
 * rule instead of silently inheriting whole-object replace.
 */
export function mergeFrameSettings(layers: readonly (FrameSettings | undefined)[]): FrameSettings {
  const merged: FrameSettings = {};
  for (const layer of layers) {
    if (layer?.default_timerange !== undefined) {
      merged.default_timerange = layer.default_timerange;
    }
  }
  return merged;
}

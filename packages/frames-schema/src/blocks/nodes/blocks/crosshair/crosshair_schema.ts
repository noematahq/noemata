import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';

/**
 * Authoring settings for `@block/crosshair`. All optional — the reducer
 * fills defaults. The block carries settings only; the live cursor and
 * brush selection are ephemeral view state held in React (see
 * `CrosshairProvider`), never in the engine runtime.
 */
interface CrosshairSettings {
  /** Whether charts in scope show a synced crosshair + tooltip. Defaults to `true`. */
  enabled?: boolean;
  /** Maximum number of series rows shown per tooltip. Defaults to `8`. */
  top_n?: number;
  /** Whether click-drag on a time axis selects a range (sets the timerange). Defaults to `true`. */
  brush?: boolean;
}

const crosshairSettingsSchema = ts.exact<CrosshairSettings>()(
  blocksDocument.def(
    'CrosshairSettings',
    ts.object({
      enabled: ts.boolean(),
      top_n: ts.number(),
      brush: ts.boolean(),
    }),
  ),
);

/**
 * Props for `@block/crosshair`. Wraps a subtree (the dashboard whose
 * charts should share one crosshair) the same way `@block/context` and
 * `@block/panel` do.
 */
export type BlockCrosshairProps = WithBlock<CrosshairSettings, Block>;

const blockCrosshairPropsSchema: Schema<BlockCrosshairProps> = withBlockSchema(
  'BlockCrosshairProps',
  crosshairSettingsSchema,
  ts.lazy(() => blockSchema),
);

export type BlockCrosshair = {
  '@block/crosshair': BlockCrosshairProps;
};

export const blockCrosshairSchema = ts.exact<BlockCrosshair>()(
  blocksDocument.def(
    'BlockCrosshair',
    ts.robject({
      '@block/crosshair': blockCrosshairPropsSchema,
    }),
  ),
);

/**
 * Default {@link CrosshairSettings.top_n} — also what a chart's own hover
 * readout falls back to outside a crosshair scope.
 */
export const DEFAULT_CROSSHAIR_TOP_N = 8;

/**
 * Context key carrying the resolved crosshair settings to descendants.
 * `@block/crosshair` provides this (via `@block/context`) so engine-side
 * consumers — e.g. a future block-based tooltip — can read the scope's config,
 * the same way the React overlay reads it from the provider.
 */
export const CROSSHAIR_CONTEXT_KEY = '_crosshair';

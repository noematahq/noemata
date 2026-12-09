import type { Definition, Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleStringSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchemaRef } from '../block_schema_ref.ts';
import type { BlockTextInput } from '../text/text_schema.ts';
import { blockTextInputSchema } from '../text/text_schema.ts';
import type { ExpressibleJustifyContent, ExpressibleSpacing } from '../constants.ts';
import { expressibleJustifyContentSchema, expressibleSpacingSchema } from '../constants.ts';
import type { LinkTarget } from '../link/link_schema.ts';
import { linkTargetSchema } from '../link/link_schema.ts';
import type { BoxOverflow, BoxSizeProps } from '../layout_options.ts';
import { boxOverflowSchema, boxSizeSchemaFields } from '../layout_options.ts';
import { nodeIdSchema } from '../node_id_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Panel title: the input of `@block/text`, rendered with the panel's title
 * style unless it sets its own. Set `icon` for an icon before the title.
 */
export type PanelTitle = BlockTextInput;

const panelAsideSchema: Schema<Block> = blockSchemaRef;

const panelLinkSchema: Schema<LinkTarget> = ts.lazy(() => linkTargetSchema);

/**
 * The panel's own presentation props — the shared box options
 * (`width`/`height`/`padding`), header (`title`/`description`/`aside`), and
 * layout props (`gap`/`justify_content`/`chrome`). Every visualization block
 * accepts these props directly, so a standalone `@block/panel` and a
 * self-paneling visualization render identically.
 *
 * `aside` is a block rendered in the header opposite the title — the home for
 * controls that modify the panel's content (breakdown/unit/mode switchers), so
 * they live next to what they change instead of in a detached row, and for a
 * link out to the fuller view. The description affordance stays with the title,
 * since it describes the panel rather than acting on it.
 */
export type PanelProps = BoxSizeProps & {
  title?: PanelTitle;
  gap?: ExpressibleSpacing;
  /**
   * Distributes the header and body vertically when the panel is taller than
   * both, using the same values as `@block/column`. The body then takes its
   * content height. Use this only when the body sizes to its content, such as
   * a stat, text, or a content-sized column.
   */
  justify_content?: ExpressibleJustifyContent;
  description?: ExpressibleString;
  aside?: Block;
  /**
   * Makes the title and its icon a link, such as
   * `{ "frame": "@opentelemetry/services" }`. Takes the targets of
   * `@block/link` without a text child. A panel without a title shows no link.
   */
  link?: LinkTarget;
  /**
   * The card surface — background, border, and the default inner `padding`.
   * `false` strips all three (transparent, borderless, `padding: none`) so the
   * body sits directly in its slot; the header, if any, still renders. An
   * explicit `padding` wins either way. Defaults to `true`.
   */
  chrome?: boolean;
  /** Defaults to `scroll`. */
  content_overflow?: BoxOverflow;
};

/** Fields accepted by a panel and removed by {@link omitPanelProps}. */
const panelPropsSchemaFields: typeof boxSizeSchemaFields & {
  title: Schema<PanelTitle>;
  gap: Definition<ExpressibleSpacing>;
  justify_content: Definition<ExpressibleJustifyContent>;
  description: Definition<ExpressibleString>;
  aside: Schema<Block>;
  link: Schema<LinkTarget>;
  chrome: Schema<boolean>;
  content_overflow: Definition<BoxOverflow>;
} = {
  ...boxSizeSchemaFields,
  title: blockTextInputSchema,
  gap: expressibleSpacingSchema,
  justify_content: expressibleJustifyContentSchema,
  description: expressibleStringSchema,
  aside: panelAsideSchema,
  link: panelLinkSchema,
  chrome: ts.boolean(),
  content_overflow: boxOverflowSchema,
};

/**
 * What every visualization block carries beyond its own channels: the panel it
 * renders in, plus the `id` that makes its node addressable — a stable,
 * view-unique alias the runtime inspects it by (see `engine.getNodeById`).
 *
 * `empty` is deliberately *not* here. It needs per-block emptiness detection
 * and a component render path, which only some families have; putting it in the
 * shared bag would advertise a prop the others silently drop.
 */
export type VizProps = PanelProps & {
  /** Stable, view-unique node id for inspecting this panel by name. */
  id?: string;
};

/** Shared open object fragment for visualization presentation properties. */
export const vizPropsSchema: Definition<VizProps> = blocksDocument.def(
  'VizProps',
  ts.object({ ...panelPropsSchemaFields, id: nodeIdSchema }),
);

const PANEL_PROP_KEYS = new Set(Object.keys(panelPropsSchemaFields));

/**
 * Strip the panel props off a block input, leaving the block's own fields — for
 * a block that spreads the remainder somewhere they must not reach (a plot
 * mark's rest-spread into its lowered cell, or into `mergeMarkData`). Derived
 * from {@link panelPropsSchemaFields}, so a new panel prop is dropped
 * automatically.
 */
export function omitPanelProps<T extends PanelProps>(props: T): Omit<T, keyof PanelProps> {
  return Object.fromEntries(
    Object.entries(props).filter(([key]) => !PANEL_PROP_KEYS.has(key)),
  ) as Omit<T, keyof PanelProps>;
}

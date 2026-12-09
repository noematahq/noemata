import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { ExpressibleBoolean } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleBooleanSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../schema_documents.ts';
import type {
  ExpressibleAlignItems,
  ExpressibleBackgroundColor,
  ExpressibleColumns,
  ExpressibleHorizontalSpacing,
  ExpressibleHeight,
  ExpressibleWidth,
  ExpressibleJustifyContent,
  ExpressibleRows,
  ExpressibleSpacing,
  ExpressibleTextColor,
} from './constants.ts';
import {
  expressibleAlignItemsSchema,
  expressibleBackgroundColorSchema,
  expressibleColumnsSchema,
  expressibleHorizontalSpacingSchema,
  expressibleHeightSchema,
  expressibleWidthSchema,
  expressibleJustifyContentSchema,
  expressibleRowsSchema,
  expressibleSpacingSchema,
  expressibleTextColorSchema,
} from './constants.ts';

/**
 * Box-model options shared by every container that sizes and pads itself
 * (`@block/box`, `@block/stack`, `@block/column`, `@block/row`, `@block/panel`,
 * `@block/sidebar`, `@block/option`, `@block/timerange`). All three are
 * expressible, so a container can size and pad itself from context — a drawer
 * that widens for a detail view, a panel whose height follows a density
 * control.
 */
export type BoxSizeProps = {
  /** Width sizing. Defaults to `auto` (content width). */
  width?: ExpressibleWidth;
  /** Height sizing. Defaults to `auto` (content height). */
  height?: ExpressibleHeight;
  /** Inner padding around the content. Defaults to `none`. */
  padding?: ExpressibleSpacing;
};

/** Schema fields for {@link BoxSizeProps}, spread into each block's own schema. */
export const boxSizeSchemaFields: {
  width: Definition<ExpressibleWidth>;
  height: Definition<ExpressibleHeight>;
  padding: Definition<ExpressibleSpacing>;
} = {
  width: expressibleWidthSchema,
  height: expressibleHeightSchema,
  padding: ts.lazy(() => expressibleSpacingSchema) as Definition<ExpressibleSpacing>,
};

/**
 * Color options of the plain layout containers (`@block/box`, `@block/stack`,
 * `@block/column`, `@block/row`). Both are expressible, so a row's tint can
 * follow the severity of the record it shows.
 */
export type BoxColorProps = {
  /**
   * Foreground color of the text inside the container, on the `@block/text`
   * palette. Children that set their own color keep it. Defaults to the
   * inherited color.
   */
  color?: ExpressibleTextColor;
  /**
   * Background tint, on the `@block/badge` palette. `error`, `warning`,
   * `success`, and `info` fill the container with that palette's subtle
   * surface and color its text with the palette's foreground. `muted` uses
   * the gray subtle surface and `inverted` the gray solid surface. Buttons and
   * Markdown code inside take their colors from the palette. `default` leaves
   * the container untinted.
   */
  background_color?: ExpressibleBackgroundColor;
};

/** Schema fields for {@link BoxColorProps}, spread into each block's own schema. */
const boxColorSchemaFields: {
  color: Definition<ExpressibleTextColor>;
  background_color: Definition<ExpressibleBackgroundColor>;
} = {
  color: expressibleTextColorSchema,
  background_color: expressibleBackgroundColorSchema,
};

/** The box-model and color options of the plain layout containers. */
export type BoxStyleProps = BoxSizeProps & BoxColorProps;

/** Shared open object fragment for container size and color properties. */
export const boxStyleSchema: Definition<BoxStyleProps> = blocksDocument.def(
  'BoxStyleProps',
  ts.object({ ...boxSizeSchemaFields, ...boxColorSchemaFields }),
);

/**
 * How a box displays content taller than its `height` or `max_height`.
 * `scroll` enables scrolling; `fade` clips the content and fades its bottom
 * edge when the content overflows. Panel bodies accept the same values through
 * `content_overflow`.
 */
export type BoxOverflow = 'scroll' | 'fade';

export const boxOverflowSchema = ts.exact<BoxOverflow>()(
  blocksDocument.def('BoxOverflow', ts.string(['scroll', 'fade'])),
);

/** Options of a box beyond {@link BoxStyleProps}, which `@block/text` and `@block/link` also take. */
type BoxSurfaceProps = {
  /** Largest width, such as `80c`. Defaults to no limit. */
  max_width?: ExpressibleColumns;
  /** Largest height, such as `12r`. Defaults to no limit. */
  max_height?: ExpressibleRows;
  /**
   * Draws a 1px border inside the box, one step from the `background_color`
   * fill. Applies only with a `background_color` other than `default`.
   * Defaults to `false`.
   */
  border?: ExpressibleBoolean;
  /**
   * How content taller than `height` or `max_height` is shown. Without it, a
   * box without a height limit grows with its content, and a limited box lets
   * the content overflow visibly.
   */
  overflow?: BoxOverflow;
};

/** Every option of `@block/box`. */
export type BoxProps = BoxStyleProps & BoxSurfaceProps;

/** Schema fields for {@link BoxSurfaceProps}. */
export const boxSurfaceSchemaFields = {
  max_width: expressibleColumnsSchema,
  max_height: expressibleRowsSchema,
  border: expressibleBooleanSchema,
  overflow: boxOverflowSchema,
};

/** Schema fields for {@link BoxProps}, spread into blocks that extend the box. */
export const boxSchemaFields = {
  ...boxSizeSchemaFields,
  ...boxColorSchemaFields,
  ...boxSurfaceSchemaFields,
};

/**
 * Flex layout options shared by multi-child containers (`@block/stack`,
 * `@block/column`, `@block/row`). All expressible: the same list reflows for a
 * chosen density or orientation without restating the container.
 */
export type StackLayoutProps = {
  /** Space between children. Defaults to `md`. */
  gap?: ExpressibleSpacing;
  /** Cross-axis alignment of children. */
  align_items?: ExpressibleAlignItems;
  /** Main-axis distribution of children. Defaults to `start`. */
  justify_content?: ExpressibleJustifyContent;
  /**
   * Draw a rule between adjacent children, centred in the `gap` on either side
   * of it. Children that render nothing (a `@block/case` branch resolving to a
   * `@block/fragment`) get no rule. Defaults to `false`.
   */
  divider?: ExpressibleBoolean;
};

/** Layout fields shared by the row and column fragments. */
const stackLayoutSchemaFields = {
  gap: expressibleSpacingSchema,
  align_items: expressibleAlignItemsSchema,
  justify_content: expressibleJustifyContentSchema,
  divider: expressibleBooleanSchema,
};

/** Shared open object fragment for column layout properties. */
export const stackLayoutSchema: Definition<StackLayoutProps> = blocksDocument.def(
  'StackLayoutProps',
  ts.object(stackLayoutSchemaFields),
);

/** Layout props for row containers. The gap accepts `2xs`. */
export type RowLayoutProps = Omit<StackLayoutProps, 'gap'> & {
  /** Space between children. Defaults to `md`. */
  gap?: ExpressibleHorizontalSpacing;
};

/** Shared open object fragment for row layout properties and horizontal gap options. */
export const rowLayoutSchema: Definition<RowLayoutProps> = blocksDocument.def(
  'RowLayoutProps',
  ts.object({ ...stackLayoutSchemaFields, gap: expressibleHorizontalSpacingSchema }),
);

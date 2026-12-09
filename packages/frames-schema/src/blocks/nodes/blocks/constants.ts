import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { asExpressibleSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../schema_documents.ts';

/** A column count, such as `'12c'`. */
export type Columns = `${number}c`;

/** A row count, such as `'24r'`. */
export type Rows = `${number}r`;

/**
 * Box or stack width: `auto`, `fill`, or a fixed column count such as `'60c'`.
 * `fill` grows along the main axis of a flex parent.
 */
export type Width = 'auto' | 'fill' | Columns;

/**
 * Box or stack height: `auto`, `fill`, or a fixed row count such as `'24r'`.
 * `fill` grows along the main axis of a flex parent.
 */
export type Height = 'auto' | 'fill' | Rows;

/**
 * Defines the schema for width or height.
 */
function axisSchema(name: string, suffix: 'c' | 'r') {
  return blocksDocument.def(
    name,
    ts.oneOf([ts.string('auto'), ts.string('fill'), ts.string({ pattern: `^\\d+${suffix}$` })]),
  );
}

const widthSchema = axisSchema('Width', 'c') as Definition<Width>;
const heightSchema = axisSchema('Height', 'r') as Definition<Height>;

export type ExpressibleWidth = Expressible<Width>;
export type ExpressibleHeight = Expressible<Height>;

export const expressibleWidthSchema = asExpressibleSchema(
  'ExpressibleWidth',
  widthSchema,
) as Definition<ExpressibleWidth>;

export const expressibleHeightSchema = asExpressibleSchema(
  'ExpressibleHeight',
  heightSchema,
) as Definition<ExpressibleHeight>;

/** Schema for a fixed column count. */
export const columnsSchema = blocksDocument.def(
  'Columns',
  ts.string({ pattern: '^\\d+c$' }),
) as Definition<Columns>;

/** Schema for a fixed row count. */
export const rowsSchema = blocksDocument.def(
  'Rows',
  ts.string({ pattern: '^\\d+r$' }),
) as Definition<Rows>;

export type ExpressibleColumns = Expressible<Columns>;

export const expressibleColumnsSchema = asExpressibleSchema(
  'ExpressibleColumns',
  columnsSchema,
) as Definition<ExpressibleColumns>;

export type ExpressibleRows = Expressible<Rows>;

export const expressibleRowsSchema = asExpressibleSchema(
  'ExpressibleRows',
  rowsSchema,
) as Definition<ExpressibleRows>;

/** How text treats whitespace and line wrapping. The values are the CSS `white-space` values. */
export type WhiteSpace = 'normal' | 'nowrap' | 'pre' | 'pre-wrap' | 'pre-line' | 'break-spaces';

const whiteSpaceSchema = ts.exact<WhiteSpace>()(
  blocksDocument.def(
    'WhiteSpace',
    ts.string(['normal', 'nowrap', 'pre', 'pre-wrap', 'pre-line', 'break-spaces']),
  ),
);

export type ExpressibleWhiteSpace = Expressible<WhiteSpace>;

export const expressibleWhiteSpaceSchema = ts.exact<ExpressibleWhiteSpace>()(
  asExpressibleSchema('ExpressibleWhiteSpace', whiteSpaceSchema),
);

/** How text cut off by its box ends. The values are the CSS `text-overflow` values. */
export type TextOverflow = 'clip' | 'ellipsis';

const textOverflowSchema = ts.exact<TextOverflow>()(
  blocksDocument.def('TextOverflow', ts.string(['clip', 'ellipsis'])),
);

export type ExpressibleTextOverflow = Expressible<TextOverflow>;

export const expressibleTextOverflowSchema = ts.exact<ExpressibleTextOverflow>()(
  asExpressibleSchema('ExpressibleTextOverflow', textOverflowSchema),
);

export type AlignItems = 'center' | 'start' | 'end';

const alignItemsSchema = ts.exact<AlignItems>()(
  blocksDocument.def('AlignItems', ts.string(['center', 'start', 'end'])),
);

export type ExpressibleAlignItems = Expressible<AlignItems>;

export const expressibleAlignItemsSchema = ts.exact<ExpressibleAlignItems>()(
  asExpressibleSchema('ExpressibleAlignItems', alignItemsSchema),
);

export type Size = '2xs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';

export const sizeSchema = ts.exact<Size>()(
  blocksDocument.def(
    'Size',
    ts.string({
      enum: ts.enum('2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl'),
    }),
  ),
);

export type ExpressibleSize = Expressible<Size>;

export const expressibleSizeSchema = ts.exact<ExpressibleSize>()(
  asExpressibleSchema('ExpressibleSize', sizeSchema),
);

/**
 * Emphasis of a button or checkbox control.
 * - `secondary` — a neutral fill that sits beside other controls. The default.
 * - `primary` — the brand fill of the view's main action. Use it at most once
 *   per view.
 */
export type ControlVariant = 'primary' | 'secondary';

const controlVariantSchema = ts.exact<ControlVariant>()(
  blocksDocument.def('ControlVariant', ts.string(['primary', 'secondary'])),
);

export type ExpressibleControlVariant = Expressible<ControlVariant>;

export const expressibleControlVariantSchema = ts.exact<ExpressibleControlVariant>()(
  asExpressibleSchema('ExpressibleControlVariant', controlVariantSchema),
);

/** Gap or padding size. `2xs` is available only in {@link HorizontalSpacing}. */
export type Spacing = Exclude<Size, '2xs'> | 'none';

const spacingSchema = ts.exact<Spacing>()(
  blocksDocument.def('Spacing', ts.string(['none', 'xs', 'sm', 'md', 'lg', 'xl', '2xl'])),
);

export type ExpressibleSpacing = Expressible<Spacing>;

export const expressibleSpacingSchema = ts.exact<ExpressibleSpacing>()(
  asExpressibleSchema('ExpressibleSpacing', spacingSchema),
);

/** {@link Spacing} plus `2xs`, for horizontal gaps. */
export type HorizontalSpacing = Spacing | '2xs';

const horizontalSpacingSchema = ts.exact<HorizontalSpacing>()(
  blocksDocument.def(
    'HorizontalSpacing',
    ts.string(['none', '2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl']),
  ),
);

export type ExpressibleHorizontalSpacing = Expressible<HorizontalSpacing>;

export const expressibleHorizontalSpacingSchema = ts.exact<ExpressibleHorizontalSpacing>()(
  asExpressibleSchema('ExpressibleHorizontalSpacing', horizontalSpacingSchema),
);

export type TextColor = 'default' | 'muted' | 'inverted' | 'error' | 'warning' | 'success';

const textColorSchema = ts.exact<TextColor>()(
  blocksDocument.def(
    'TextColor',
    ts.string({
      enum: ts.enum('default', 'muted', 'inverted', 'error', 'warning', 'success'),
    }),
  ),
);

export type ExpressibleTextColor = Expressible<TextColor>;

export const expressibleTextColorSchema = ts.exact<ExpressibleTextColor>()(
  asExpressibleSchema('ExpressibleTextColor', textColorSchema),
);

/** A font weight on the theme's `fontWeights` scale. */
export type FontWeight = 'normal' | 'medium' | 'semibold' | 'bold';

const fontWeightSchema = ts.exact<FontWeight>()(
  blocksDocument.def(
    'FontWeight',
    ts.string({
      enum: ts.enum('normal', 'medium', 'semibold', 'bold'),
    }),
  ),
);

export type ExpressibleFontWeight = Expressible<FontWeight>;

export const expressibleFontWeightSchema = ts.exact<ExpressibleFontWeight>()(
  asExpressibleSchema('ExpressibleFontWeight', fontWeightSchema),
);

export type BackgroundColor = TextColor | 'info';

const BACKGROUND_COLORS: ReadonlySet<string> = new Set<BackgroundColor>([
  'default',
  'muted',
  'inverted',
  'error',
  'warning',
  'success',
  'info',
]);

/** Whether a value read from a data column names a {@link BackgroundColor} tone. */
export function isBackgroundColor(value: unknown): value is BackgroundColor {
  return typeof value === 'string' && BACKGROUND_COLORS.has(value);
}

export const backgroundColorSchema = ts.exact<BackgroundColor>()(
  blocksDocument.def('BackgroundColor', ts.oneOf([textColorSchema, ts.string('info')])),
);

export type ExpressibleBackgroundColor = Expressible<BackgroundColor>;

export const expressibleBackgroundColorSchema = ts.exact<ExpressibleBackgroundColor>()(
  asExpressibleSchema('ExpressibleBackgroundColor', backgroundColorSchema),
);

/**
 * Main-axis distribution of a flex container's children. `start`/`center`/`end`
 * pack the children at that edge; the `space-*` values distribute the free space
 * between them.
 */
export type JustifyContent =
  'start' | 'center' | 'end' | 'space-between' | 'space-around' | 'space-evenly';

const justifyContentSchema = ts.exact<JustifyContent>()(
  blocksDocument.def(
    'JustifyContent',
    ts.string(['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly']),
  ),
);

export type ExpressibleJustifyContent = Expressible<JustifyContent>;

export const expressibleJustifyContentSchema = ts.exact<ExpressibleJustifyContent>()(
  asExpressibleSchema('ExpressibleJustifyContent', justifyContentSchema),
);

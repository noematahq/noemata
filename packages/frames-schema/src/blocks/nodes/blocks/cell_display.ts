import type { ExpressibleFormat } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleFormatSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { ExpressibleBackgroundColor, ExpressibleTextColor } from './constants.ts';
import { expressibleBackgroundColorSchema, expressibleTextColorSchema } from './constants.ts';

/**
 * How a single scalar value is presented in a record- or table-shaped block —
 * carried by a {@link import("./cell_column.ts").CellColumnValue}, the column
 * vocabulary `@block/table` and `@block/kv` share.
 */
export interface CellDisplay {
  /**
   * Formats a numeric or date value (bytes, duration, percent, currency, …).
   * Applied only when the resolved value is a number/date; strings pass
   * through. On a field bound to a view scalar it defaults to that scalar's
   * declared format.
   *
   * Resolved once per column, not per row — unlike {@link color}, which is per
   * row with the row's fields in context. A format describes the column, so an
   * expression here follows the page's state (a unit toggle) rather than the
   * data.
   */
  format?: ExpressibleFormat;
  /**
   * Semantic tone for the value text. Resolved per row with the row's fields
   * bound in context, so an `@expr/case` over a row field yields conditional
   * formatting; a literal tone applies to every row.
   */
  color?: ExpressibleTextColor;
  /**
   * Semantic tone for the cell background. Resolved per row with the row's
   * fields bound in context, so an `@expr/case` over a row field yields
   * conditional row tinting; a literal tone applies to every row. In
   * `@block/table` the tint fills the whole cell with the same surface as a
   * container's `background_color`;
   * `@block/kv` does not yet consume this and ignores it.
   */
  background_color?: ExpressibleBackgroundColor;
}

/**
 * The {@link CellDisplay} properties as a schema map, to spread into a field /
 * column object schema. Kept as a property map rather than a standalone `$def`
 * so each block's field object stays closed (`additionalProperties: false`) and
 * flat, which the block-variant `withBlockSchema` promotion depends on.
 */
export const cellDisplayProps = {
  format: expressibleFormatSchema,
  color: expressibleTextColorSchema,
  background_color: expressibleBackgroundColorSchema,
};

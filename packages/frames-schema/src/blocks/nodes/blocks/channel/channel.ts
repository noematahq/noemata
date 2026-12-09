import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import { queryValueExpressionTextSchema } from '@noemata/sql/structured_query.ts';
import { ts, type Definition } from '@noemata/tinyschema';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { asExpressibleSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * The data-bound arm of a {@link ChannelSpec}: a SQL scalar expression
 * evaluated against the mark's source. When the block builds the query — its
 * `from` names a view table — the expression becomes a `select` item, so an
 * aggregate like `avg(Duration)` is the normal case; when `from` resolves to an
 * already-materialized table, it reads back as one of that table's columns.
 */
type ChannelValue = QueryValueExpressionText;
const channelValueSchema = ts.exact<ChannelValue>()(
  blocksDocument.def('ChannelValue', queryValueExpressionTextSchema),
);

/** An explicit constant channel value (e.g. a CSS color), never read as data. */
type ChannelLiteral = { literal: string | number | boolean };

const channelLiteralSchema = ts.exact<ChannelLiteral>()(
  blocksDocument.def(
    'ChannelLiteral',
    // A plain string, not a `ChannelValue` — a literal is never query text, so
    // it must not resolve to a query-text kind (`queryTextKindAtPath`).
    ts.robject({ literal: ts.oneOf([ts.string(), ts.number(), ts.boolean()]) }),
  ),
);

/**
 * A channel value that is a constant rather than a column reference: a bare
 * `number`, or an explicit `{ literal }`. The formal `{ literal }` form is how a
 * string constant (a CSS color, a fixed label) is distinguished from a column
 * name; a bare number is unambiguous and so is accepted directly.
 */
export type ChannelConstant = number | ChannelLiteral;

export const channelConstantSchema = ts.exact<ChannelConstant>()(
  blocksDocument.def('ChannelConstant', ts.oneOf([ts.number(), channelLiteralSchema])),
);

/**
 * A channel spec specifies what data maps to a visual channel.
 * - `string` — a {@link ChannelValue}: a SQL scalar expression against the
 *   source, which is an aggregate when the block builds the query and a column
 *   name when the source is an already-materialized table
 * - `number` — a constant value
 * - `{ literal: string | number | boolean }` — an explicit constant (e.g. a CSS color)
 *
 * Use `{ literal: 'steelblue' }` when a string value is a constant rather than
 * data — a plain string is always read as query text.
 */
export type ChannelSpec = ChannelValue | ChannelConstant;

const channelSpecSchema = ts.exact<ChannelSpec>()(
  blocksDocument.def('ChannelSpec', ts.oneOf([channelValueSchema, channelConstantSchema])),
);

/**
 * A channel as a slot: the {@link ChannelSpec} itself, or an expression
 * resolving to one. This is what lets a chart's measure follow a control —
 * `"y": { "@expr/get_context": "measure" }` — instead of the frame carrying one
 * near-identical mark per choice.
 *
 * One slot over the whole `ChannelSpec` union, NOT `oneOf([Expressible<string>,
 * ChannelConstant])`: an `@expr/case` returning a column for one branch and a
 * fixed threshold for another has to satisfy the slot, and a union of an
 * expressible arm and a plain arm gives the expression arm only the column type
 * (the same reasoning as `ExpressibleStringOrBlock`).
 *
 * The reducer resolves this to a plain `ChannelSpec` before the query is built
 * — the channel *is* the SELECT item, so an unresolved expression could not be
 * compiled to SQL. See `useResolvedMarks`.
 */
export type ExpressibleChannelSpec = Expressible<ChannelSpec>;

export const expressibleChannelSpecSchema = ts.exact<ExpressibleChannelSpec>()(
  asExpressibleSchema('ExpressibleChannelSpec', channelSpecSchema),
);

/**
 * A value channel: one channel or a list of them (several series). Expressible
 * at both positions — the whole channel (an expression choosing between a
 * single measure and a list) and each item of an authored list, so varying one
 * series doesn't mean restating its siblings.
 */
export type ExpressiblePlotChannel = Expressible<ChannelSpec | ExpressibleChannelSpec[]>;

// The value branch is `channelSpec | Array<ExpressibleChannelSpec>`; the
// expression branch covers a whole-channel expression. `ts.exact` can't match
// the nested `Expressible` through the array, so the annotation pins it
// structurally.
export const expressiblePlotChannelSchema: Definition<ExpressiblePlotChannel> = asExpressibleSchema(
  'ExpressiblePlotChannel',
  ts.oneOf([channelSpecSchema, ts.array(expressibleChannelSpecSchema)]),
) as Definition<ExpressiblePlotChannel>;

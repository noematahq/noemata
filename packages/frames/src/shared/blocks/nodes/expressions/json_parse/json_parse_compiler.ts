import { Type, utf8 } from '@uwdata/flechette';
import { CodecDecodeError } from '@noemata/table/codec_errors.ts';
import { Column } from '@noemata/table/column.ts';
import { describe } from '@noemata/table/describe.ts';
import { Scalar } from '@noemata/table/scalar.ts';
import { Table } from '@noemata/table/table.ts';
import {
  codecAcceptedTypeIds,
  codecAcceptsType,
  resolveValueCodec,
} from '@noemata/table/value_codec.ts';
import { mergeMeta } from '@noemata/table/value_meta.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { ExprJsonParseInput } from '@noemata/frames-schema/blocks/nodes/expressions/json_parse/json_parse_schema.ts';
import { pipedExpression } from '../piped_expression.ts';

const CODEC_NAME = 'json';
const jsonCodec = resolveValueCodec(CODEC_NAME);

/**
 * Lift the `json` {@link import('../../../../values/value_codec.ts').ValueCodec}
 * over a single source value. Element-wise (a unary `string → value`),
 * so it has no column to name on its own — its natural input is a
 * {@link Column} or a {@link Scalar}, mirroring the codec boundary:
 *
 * - `Column` → `Column` re-tagged `codec: 'json'`. Lazy: the physical
 *   Arrow bytes are untouched and each cell decodes on first read. The
 *   column must be an Arrow string — `Utf8` / `LargeUtf8` / `Utf8View`,
 *   plain or dictionary-encoded (a `LowCardinality(String)`) — anything
 *   else fails fast on the codec's physical-type guard (in the
 *   {@link Column} constructor).
 * - `Scalar` → `Scalar` eager-decoded — there is no lazy read path for
 *   a scalar — keeping the physical `type`, the decoded `value`, and a
 *   `codec: 'json'` tag, exactly as {@link Column.at} yields a codec
 *   cell. A `null` value stays null (just tagged).
 * - raw `string` → the decoded value (a plain object/array/primitive),
 *   unwrapped. This is the context/expression path: the parsed value
 *   flows straight into a binding or `@expr/handlebars` (`{{x.field}}`),
 *   where a `Scalar` envelope would not expose its fields.
 * - `null` / `undefined` → `null`.
 * - A `Table` is rejected: it names no column. Place `@expr/json_parse`
 *   in an `@expr/map` entry (which feeds the named column) instead.
 */
export function parseJSONExpression(source: unknown): unknown {
  if (source == null) {
    return null;
  }
  if (source instanceof Column) {
    return source.withMeta({ codec: CODEC_NAME });
  }
  if (source instanceof Scalar) {
    return parseScalar(source);
  }
  if (source instanceof Table) {
    throw new TypeError(
      `@expr/json_parse: cannot parse a whole Table — it names no column to parse. ` +
        `Use it in an @expr/map entry (which feeds the named column), or feed a single Column.`,
    );
  }
  if (typeof source === 'string') {
    return decode(source);
  }
  throw new TypeError(
    `@expr/json_parse: expected a Column, Scalar, or JSON string, got ${describe(source)}.`,
  );
}

function decode(physical: string): unknown {
  try {
    return jsonCodec.decode(physical, utf8());
  } catch (cause) {
    throw new CodecDecodeError({ codec: CODEC_NAME, index: 0, physical, cause });
  }
}

function parseScalar(scalar: Scalar): Scalar {
  // Validate the physical type up front — even for a null value — so a
  // non-string scalar can't be silently mis-tagged (mirrors the
  // type guard the `Column` path runs regardless of null content). A
  // `Null`-typed scalar carries no concrete type and is the null value
  // itself, so it passes straight through.
  if (scalar.type.typeId !== Type.Null && !codecAcceptsType(jsonCodec, scalar.type)) {
    throw new TypeError(
      `@expr/json_parse: codec "${CODEC_NAME}" does not accept Arrow type id ${scalar.type.typeId} ` +
        `(accepts type ids: ${codecAcceptedTypeIds(jsonCodec).join(', ')}).`,
    );
  }
  if (scalar.value == null) {
    return scalar.withMeta({ codec: CODEC_NAME });
  }
  return new Scalar(
    scalar.type,
    decode(scalar.value as string),
    mergeMeta(scalar.meta, { codec: CODEC_NAME }),
  );
}

/** `@expr/json_parse`: each value of `from` mapped through {@link parseJSONExpression}. */
const JsonParseExpression = pipedExpression({
  read: (input: ExprJsonParseInput) => normalizeOperableExpressionInput(input),
  project: (_props, value) => parseJSONExpression(value),
});

export default JsonParseExpression;

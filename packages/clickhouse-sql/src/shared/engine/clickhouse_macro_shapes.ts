import { NO_CURSOR, type Cursor } from '@noemata/sql/engine/cursor.ts';
import { AST_TAG, CALL, NUMBER, STRING } from '../../../artifacts/ast_tags.ts';
import { stringTextValue } from '../text.ts';
import type { ClickHouseSyntax } from './clickhouse_syntax.ts';

/**
 * The macro expansions that the in-memory executor reproduces as one
 * operation each, described once as {@link MacroShape}s. `expand_macro.ts`
 * and `route_segment_template.ts` build the expansions' nodes from the
 * descriptions (`macro_shape_expansion.ts`), and the recognizers below match
 * a record against them, so the function names, the argument order and the
 * literals of an expansion are written in this module only.
 *
 * A fragment holds a macro as its expansion, so the planner recognizes the
 * expansion by its shape. Apart from the operand, the calls and the literals
 * of a recognized expansion lie in one fragment: a call, a literal or an
 * argument list behind a hole or a reference is not part of a shape, so a
 * shape reads the same in a template's body and in each use of the template.
 * `clickhouse_macro_shapes.test.ts` fails when the expansion that a macro
 * node renders to is no longer the text that its shape describes.
 *
 * @module
 */

/**
 * A part of a macro expansion: an operand by its name, a string or a number
 * literal, or a call of a function without modifiers over parts.
 */
export type MacroShape =
  | { readonly operand: string }
  | { readonly string: string }
  | { readonly number: number }
  | { readonly call: { readonly name: string; readonly arguments: readonly MacroShape[] } };

/** The `DateTime64` scale of milliseconds. */
export const MILLISECOND_SCALE = 3;
/** The `formatDateTime` pattern of an ISO 8601 timestamp with microseconds. */
export const ISO_TIMESTAMP_FORMAT = '%Y-%m-%dT%H:%i:%S.%f';
/** The length of an ISO 8601 timestamp with milliseconds. */
export const ISO_TIMESTAMP_LENGTH = 23;
/** The UTC designator an ISO 8601 timestamp ends in. */
export const ISO_TIMESTAMP_ZONE = 'Z';

/** Characters retained by route encoding after ClickHouse's encodeURLComponent call. */
export const ROUTE_SEGMENT_RESTORES: ReadonlyArray<readonly [string, string]> = [
  ['%21', '!'],
  ['%27', "'"],
  ['%28', '('],
  ['%29', ')'],
  ['%2A', '*'],
  ['%40', '@'],
];

/** The operand that each expansion below reads its value from. */
const SOURCE: MacroShape = { operand: 'source' };
const UTC: MacroShape = { string: 'UTC' };

function call(name: string, ...parts: MacroShape[]): MacroShape {
  return { call: { name, arguments: parts } };
}

/** `shape` with each operand that `parts` names replaced by its part. */
function withParts(shape: MacroShape, parts: Readonly<Record<string, MacroShape>>): MacroShape {
  if ('operand' in shape) {
    return parts[shape.operand] ?? shape;
  }
  if (!('call' in shape)) {
    return shape;
  }
  const { name, arguments: operands } = shape.call;
  return call(name, ...operands.map((operand) => withParts(operand, parts)));
}

/**
 * The expansion of `sha256_hex`. `hex` is uppercase in ClickHouse; `lower`
 * matches JS `bytesToHex` / `@noble/hashes`, the executor's output.
 */
export const SHA256_HEX_SHAPE: MacroShape = call('lower', call('hex', call('SHA256', SOURCE)));

/** The expansion of `iso_timestamp`: the first 23 characters of the UTC time with microseconds, and `Z`. */
export const ISO_TIMESTAMP_SHAPE: MacroShape = call(
  'concat',
  call(
    'substring',
    call(
      'formatDateTime',
      call('toDateTime64', SOURCE, { number: MILLISECOND_SCALE }, UTC),
      { string: ISO_TIMESTAMP_FORMAT },
      UTC,
    ),
    { number: 1 },
    { number: ISO_TIMESTAMP_LENGTH },
  ),
  { string: ISO_TIMESTAMP_ZONE },
);

/** The innermost call of the expansion of `encode_route_segment`. */
export const ROUTE_SEGMENT_ENCODE_SHAPE: MacroShape = call('encodeURLComponent', SOURCE);

/**
 * One restore of the expansion of `encode_route_segment`: the operand
 * `source` with the text `escape` replaced by the text `character`.
 */
export const ROUTE_SEGMENT_RESTORE_SHAPE: MacroShape = call(
  'replaceAll',
  SOURCE,
  { operand: 'escape' },
  { operand: 'character' },
);

/**
 * The expansion of `encode_route_segment`. `encodeURLComponent` also escapes
 * the marks `encodeURIComponent` keeps; a restore for each of
 * {@link ROUTE_SEGMENT_RESTORES}, the last outermost, yields the router's
 * segment encoding.
 */
const ROUTE_SEGMENT_SHAPE: MacroShape = ROUTE_SEGMENT_RESTORES.reduce(
  (source, [escape, character]) =>
    withParts(ROUTE_SEGMENT_RESTORE_SHAPE, {
      source,
      escape: { string: escape },
      character: { string: character },
    }),
  ROUTE_SEGMENT_ENCODE_SHAPE,
);

/**
 * Whether the word at `part` lies in the fragment of `head`, the outermost
 * call of an expansion: it is no hole and no reference, and it is read in the
 * region and the environment of `head`. An element that a hole splices into
 * a list is read in the environment outside the composition that binds the
 * hole, so it is no part of the fragment either.
 */
function inFragment(syntax: ClickHouseSyntax, head: Cursor, part: Cursor): boolean {
  const { cursors } = syntax;
  return part === head || (!cursors.indirect(part) && cursors.local(head, part) !== -1);
}

/**
 * The argument list of the record at `expression`, when the record lies in
 * the fragment of `head` and is a call of the function `name` with `count`
 * arguments and no modifier; `NO_CURSOR` otherwise.
 */
function plainCall(
  syntax: ClickHouseSyntax,
  head: Cursor,
  expression: Cursor,
  name: string,
  count: number,
): Cursor {
  const { cursors } = syntax;
  if (
    !inFragment(syntax, head, expression) ||
    cursors.tag(expression) !== AST_TAG.call ||
    cursors.text(expression, CALL.name) !== name
  ) {
    return NO_CURSOR;
  }
  if (
    cursors.flag(expression, CALL.distinct) ||
    cursors.optional(expression, CALL.parameters) !== NO_CURSOR ||
    cursors.optional(expression, CALL.filter) !== NO_CURSOR ||
    cursors.optional(expression, CALL.nulls) !== NO_CURSOR ||
    cursors.optional(expression, CALL.over) !== NO_CURSOR
  ) {
    return NO_CURSOR;
  }
  const args = cursors.child(expression, CALL.args);
  return !cursors.indirect(args) && cursors.length(args) === count ? args : NO_CURSOR;
}

/**
 * Whether the record at `part` reads as `shape`, with its calls and literals
 * in the fragment of `head`. An operand of the shape is any value.
 */
function matches(syntax: ClickHouseSyntax, head: Cursor, part: Cursor, shape: MacroShape): boolean {
  const { cursors } = syntax;
  if ('operand' in shape) {
    return true;
  }
  if ('string' in shape) {
    return (
      inFragment(syntax, head, part) &&
      cursors.tag(part) === AST_TAG.string &&
      stringTextValue(cursors.text(part, STRING.text)!) === shape.string
    );
  }
  if ('number' in shape) {
    return (
      inFragment(syntax, head, part) &&
      cursors.tag(part) === AST_TAG.number &&
      cursors.text(part, NUMBER.text) === String(shape.number)
    );
  }
  const { name, arguments: parts } = shape.call;
  const args = plainCall(syntax, head, part, name, parts.length);
  if (args === NO_CURSOR) {
    return false;
  }
  for (let index = 0; index < parts.length; index++) {
    if (!matches(syntax, head, cursors.element(args, index), parts[index]!)) {
      return false;
    }
  }
  return true;
}

/**
 * The argument indexes that lead from the outermost call of `shape` to its
 * operand `source`, or `undefined` for a shape without that operand.
 */
function sourcePath(shape: MacroShape): number[] | undefined {
  if ('operand' in shape) {
    return shape.operand === 'source' ? [] : undefined;
  }
  if (!('call' in shape)) {
    return undefined;
  }
  const parts = shape.call.arguments;
  for (let index = 0; index < parts.length; index++) {
    const path = sourcePath(parts[index]!);
    if (path !== undefined) {
      return [index, ...path];
    }
  }
  return undefined;
}

/**
 * The recognizer of the expansion `shape`, which reads its operand `source`
 * once: the cursor of that operand when the record at `expression` has the
 * shape, and `NO_CURSOR` for another expression.
 */
function recognizer(shape: MacroShape): (syntax: ClickHouseSyntax, expression: Cursor) => Cursor {
  const path = sourcePath(shape)!;
  return (syntax, expression) => {
    const { cursors } = syntax;
    const head = cursors.direct(expression);
    if (!matches(syntax, head, head, shape)) {
      return NO_CURSOR;
    }
    let part = head;
    for (const index of path) {
      part = cursors.element(cursors.child(part, CALL.args), index);
    }
    return part;
  };
}

/** The operand `x` of `lower(hex(SHA256(x)))`, the expansion of `sha256_hex`; `NO_CURSOR` for another expression. */
export const sha256HexSource = recognizer(SHA256_HEX_SHAPE);

/**
 * The operand `x` of the expansion of `iso_timestamp`,
 * `concat(substring(formatDateTime(toDateTime64(x, 3, 'UTC'), <format>, 'UTC'), 1, 23), 'Z')`;
 * `NO_CURSOR` for another expression.
 */
export const isoTimestampSource = recognizer(ISO_TIMESTAMP_SHAPE);

/**
 * The operand `x` of the expansion of `encode_route_segment`: a
 * `replaceAll` call for each of {@link ROUTE_SEGMENT_RESTORES}, the last
 * outermost, around `encodeURLComponent(x)`; `NO_CURSOR` for another
 * expression.
 */
export const routeSegmentSource = recognizer(ROUTE_SEGMENT_SHAPE);

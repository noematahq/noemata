import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import { ASTReader } from '@noemata/sql/ast/ast_reader.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import {
  AST_BOOLEAN,
  AST_FLAG_PARAMETER,
  AST_INTEGER,
  AST_LIST_KIND,
  AST_PARAMETER,
  AST_PARAMETER_FIELDS,
  AST_STRING,
  AST_TRUE,
  astKind,
  astPayload,
} from '@noemata/sql/ast/ast_words.ts';
import type { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import {
  AST_FAMILIES,
  AST_ROOTS,
  AST_SHAPES,
  AST_TAG,
  RAW,
  RAW_PLACEHOLDER,
} from '../../artifacts/ast_tags.ts';
import { isAggregateCall } from './aggregate_functions.ts';
import type { ClickHouseNode, ClickHouseRawPlaceholder } from './ast.ts';
import {
  AST_FLAG_AGGREGATE,
  AST_FLAG_POSITION_NAME,
  AST_FLAG_SUBQUERY,
  AST_FLAG_UNREADABLE_TEXT,
  AST_FLAG_WINDOW,
} from './ast_flags.ts';
import { parameterName } from './ast_parameters.ts';
import type { ASTType } from './ast_shape.ts';
import { scanPlaceholders } from './placeholders.ts';

/**
 * Encodes ClickHouse object trees as fragments and decodes fragments to
 * object trees. The tag table (`artifacts/ast_tags.ts`) gives the shape of
 * every object. A fragment holds no spans.
 *
 * @module
 */

/** The kinds of tree a fragment's root can hold. */
export type ASTRootName = keyof typeof AST_ROOTS;

/** The tag of each variant of each family, by a family name that a shape's type holds. */
const FAMILIES: Readonly<Record<string, Readonly<Record<string, number>>>> = AST_FAMILIES;

/** The shape of the name of a position of a statement's parameter list; see `parameterName`. */
const POSITION_NAME = /^qp\d+$/;

/**
 * The flags of a call of `name`: {@link AST_FLAG_WINDOW} for a call with
 * `OVER`, and otherwise {@link AST_FLAG_AGGREGATE} for a call that aggregates.
 */
export function callFlags(
  name: string,
  distinct: boolean,
  filtered: boolean,
  windowed: boolean,
): number {
  if (windowed) {
    return AST_FLAG_WINDOW;
  }
  return isAggregateCall(name, distinct, filtered) ? AST_FLAG_AGGREGATE : 0;
}

const RAW_PLACEHOLDER_MASK =
  (1 << RAW_PLACEHOLDER.name) |
  (1 << RAW_PLACEHOLDER.type) |
  (1 << RAW_PLACEHOLDER.start) |
  (1 << RAW_PLACEHOLDER.end);

/**
 * Writes the `raw` record of the text `sql` into the fragment that `writer`
 * is writing, and returns its value word. `placeholders` is what
 * `scanPlaceholders` finds in `sql`, and `undefined` for text without a
 * brace. Every writer of a `raw` record calls this, so a record whose text
 * holds a brace holds the placeholders of the text, and the fragment printer
 * does not scan it.
 */
export function writeRaw(
  writer: ASTWriter,
  sql: string,
  placeholders: readonly ClickHouseRawPlaceholder[] | undefined,
): number {
  if (placeholders === undefined) {
    const record = writer.record(AST_TAG.raw, 1 << RAW.sql);
    writer.put(record, RAW.sql, writer.string(sql));
    return record;
  }
  writer.flag(
    placeholders.length === 0 ? AST_FLAG_PARAMETER | AST_FLAG_UNREADABLE_TEXT : AST_FLAG_PARAMETER,
  );
  const list = writer.list(placeholders.length);
  for (let index = 0; index < placeholders.length; index++) {
    const { name, type, start, end } = placeholders[index]!;
    const placeholder = writer.record(AST_TAG.raw_placeholder, RAW_PLACEHOLDER_MASK);
    writer.put(placeholder, RAW_PLACEHOLDER.name, writer.string(name));
    writer.put(placeholder, RAW_PLACEHOLDER.type, writer.string(type));
    writer.put(placeholder, RAW_PLACEHOLDER.start, writer.integer(start));
    writer.put(placeholder, RAW_PLACEHOLDER.end, writer.integer(end));
    writer.element(list, index, placeholder);
  }
  const record = writer.record(AST_TAG.raw, (1 << RAW.sql) | (1 << RAW.placeholders));
  writer.put(record, RAW.sql, writer.string(sql));
  writer.put(record, RAW.placeholders, list);
  return record;
}

/** Writes `tree` as one fragment of the writer's region. */
export function encodeAST(writer: ASTWriter, tree: ClickHouseNode): ASTFragment {
  return encodeASTRoot(writer, 'node', tree);
}

/** Writes `tree`, a tree of the kind `root`, as one fragment of the writer's region. */
export function encodeASTRoot(writer: ASTWriter, root: ASTRootName, tree: object): ASTFragment {
  return writer.fragment(writeRoot, { type: AST_ROOTS[root], tree });
}

function writeRoot(writer: ASTWriter, input: { type: ASTType; tree: object }): number {
  return writeValue(writer, input.type, input.tree);
}

/**
 * Writes `value`, which `type` describes, into the fragment that `writer`
 * is writing, and returns its value word.
 */
function writeValue(writer: ASTWriter, type: ASTType, value: unknown): number {
  if (type === 'string') {
    return writer.string(value as string);
  }
  if (type === 'boolean') {
    return writer.boolean(value as boolean);
  }
  if (type === 'integer') {
    return writer.integer(value as number);
  }
  if ('record' in type) {
    return writeRecord(writer, type.record, value as Readonly<Record<string, unknown>>);
  }
  if ('family' in type) {
    const tags = FAMILIES[type.family]!;
    for (const key in value as object) {
      const tag = tags[key];
      if (tag !== undefined) {
        return writeRecord(writer, tag, value as Readonly<Record<string, unknown>>);
      }
    }
    throw new Error(`An object is no member of the ${type.family} family.`);
  }
  if ('list' in type) {
    const elements = value as readonly unknown[];
    const list = writer.list(elements.length);
    for (let index = 0; index < elements.length; index++) {
      writer.element(list, index, writeValue(writer, type.list, elements[index]));
    }
    return list;
  }
  for (const member of type.union) {
    const matches =
      member === 'string'
        ? typeof value === 'string'
        : member === 'boolean'
          ? typeof value === 'boolean'
          : member === 'integer'
            ? typeof value === 'number'
            : 'list' in member
              ? Array.isArray(value)
              : typeof value === 'object' && !Array.isArray(value);
    if (matches) {
      return writeValue(writer, member, value);
    }
  }
  throw new Error('A value is no member of its union.');
}

function writeRecord(
  writer: ASTWriter,
  tag: number,
  object: Readonly<Record<string, unknown>>,
): number {
  const shape = AST_SHAPES[tag]!;
  if (shape.form === 'value') {
    const record = writer.record(tag, 1);
    writer.put(record, 0, writeValue(writer, shape.types[0]!, object[shape.name]));
    return record;
  }
  const body =
    shape.form === 'plain' ? object : (object[shape.name] as Readonly<Record<string, unknown>>);
  if (tag === AST_TAG.param || tag === AST_TAG.query_parameter) {
    writer.flag(
      POSITION_NAME.test(body.name as string)
        ? AST_FLAG_PARAMETER | AST_FLAG_POSITION_NAME
        : AST_FLAG_PARAMETER,
    );
  }
  const { fields, types } = shape;
  let mask = 0;
  for (let field = 0; field < fields.length; field++) {
    if (body[fields[field]!] !== undefined) {
      mask |= 1 << field;
    }
  }
  if (tag === AST_TAG.call) {
    writer.flag(
      callFlags(
        body.name as string,
        body.distinct === true,
        body.filter !== undefined,
        body.over !== undefined,
      ),
    );
  } else if (tag === AST_TAG.raw) {
    const sql = body.sql as string;
    if (!sql.includes('{')) {
      return writeRaw(writer, sql, undefined);
    }
    if (sql.includes('{qp')) {
      writer.flag(AST_FLAG_POSITION_NAME);
    }
    return writeRaw(
      writer,
      sql,
      (body.placeholders as readonly ClickHouseRawPlaceholder[] | undefined) ??
        scanPlaceholders(sql),
    );
  } else if (tag === AST_TAG.subquery) {
    writer.flag(AST_FLAG_SUBQUERY);
  } else if (tag === AST_TAG.named_window) {
    writer.flag(AST_FLAG_WINDOW);
  }
  const record = writer.record(tag, mask);
  for (let field = 0; field < fields.length; field++) {
    const value = body[fields[field]!];
    if (value !== undefined) {
      writer.put(record, field, writeValue(writer, types[field]!, value));
    }
  }
  return record;
}

/**
 * The object tree of `root`, read with `regions`, which hold `root` and
 * every fragment it references. References, compositions and holes read as
 * the trees they stand for. A parameter record with a declared type reads
 * as the `param` node that the printer prints for it. A `raw` node reads
 * without the placeholders that its record holds.
 */
export function decodeAST(root: ASTFragment, regions: readonly ASTRegion[]): unknown {
  const reader = new ASTReader(regions);
  const word = reader.root(root);
  return decodeValue(reader, reader.region, reader.environment, word);
}

/** The object of the resolved value word `word`, read in `region` and `environment`. */
function decodeValue(
  reader: ASTReader,
  region: number,
  environment: number,
  word: number,
): unknown {
  switch (astKind(word)) {
    case AST_STRING:
      return reader.text(region, word);
    case AST_BOOLEAN:
      return word === AST_TRUE;
    case AST_INTEGER:
      return astPayload(word);
    case AST_LIST_KIND: {
      const elements = reader.elements(region, environment, word, []);
      const list: unknown[] = [];
      for (let at = 0; at < elements.length; at += 3) {
        list.push(decodeValue(reader, elements[at]!, elements[at + 2]!, elements[at + 1]!));
      }
      return list;
    }
    default:
      return decodeRecord(reader, region, environment, astPayload(word));
  }
}

function decodeRecord(
  reader: ASTReader,
  region: number,
  environment: number,
  offset: number,
): unknown {
  const tag = reader.tag(region, offset);
  if (tag === AST_PARAMETER) {
    const type = reader.string(region, offset, environment, AST_PARAMETER_FIELDS.type);
    if (type === undefined) {
      throw new Error('A parameter without a declared type has no object form.');
    }
    const position = reader.integer(region, offset, environment, AST_PARAMETER_FIELDS.position)!;
    return { param: { name: parameterName(position), type } };
  }
  const shape = AST_SHAPES[tag]!;
  if (shape.form === 'value') {
    const word = reader.value(region, offset, environment, 0);
    return { [shape.name]: decodeValue(reader, reader.region, reader.environment, word) };
  }
  const body: Record<string, unknown> = {};
  // The placeholders of a `raw` record repeat what a scan of its text finds, and a tree does not hold them.
  const fields = tag === AST_TAG.raw ? RAW.placeholders : shape.fields.length;
  for (let field = 0; field < fields; field++) {
    const word = reader.value(region, offset, environment, field);
    if (word !== 0) {
      body[shape.fields[field]!] = decodeValue(reader, reader.region, reader.environment, word);
    }
  }
  return shape.form === 'plain' ? body : { [shape.name]: body };
}

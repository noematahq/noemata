/**
 * The words of the flat encoding of a dialect AST. A fragment is a sequence
 * of items in the `Int32` words of one chunk of a region.
 *
 * - A record is `[tag | mask << 8, field words…]`. The mask has one bit for
 *   each field of the tag's shape that the record holds, and the record
 *   holds one word for each set bit, in field order.
 * - A list is `[length << 8, element words…]`. Its tag is {@link AST_LIST}.
 * - A field or element word is a value word: a kind in its low three bits
 *   and a payload above them.
 *
 * Offsets and string IDs are words of the region: the chunk index in the
 * bits from {@link AST_CHUNK_SHIFT} up, and the word or string of the chunk
 * below them. A record or list word names an item in the chunk of the item
 * that holds the word; another fragment is named by a reference record.
 *
 * The tags below {@link AST_FIRST_DIALECT_TAG} belong to the format. The
 * dialect defines the other tags and the fields of their shapes.
 *
 * @module
 */

/** The bits of a value word that hold its kind. */
export const AST_KIND_BITS = 3;
const KIND_MASK = (1 << AST_KIND_BITS) - 1;

/** The kind of the word `0`: a field that the record does not hold, or an absent argument. */
export const AST_ABSENT = 0;
/** The payload is the region offset of a record. */
export const AST_RECORD = 1;
/** The payload is the region offset of a list. */
export const AST_LIST_KIND = 2;
/** The payload is a string ID of the region. */
export const AST_STRING = 3;
/** The payload is `0` or `1`. */
export const AST_BOOLEAN = 4;
/** The payload is an unsigned integer below 2^29. */
export const AST_INTEGER = 5;
/** The payload is the index of a slot of the template whose prepared body holds the word. */
export const AST_HOLE = 6;

export const AST_FALSE = AST_BOOLEAN;
export const AST_TRUE = (1 << AST_KIND_BITS) | AST_BOOLEAN;

/** The largest payload of a value word. */
export const AST_MAX_PAYLOAD = (1 << (32 - AST_KIND_BITS)) - 1;

/** The kind of the value word `word`. */
export function astKind(word: number): number {
  return word & KIND_MASK;
}

/** The payload of the value word `word`. */
export function astPayload(word: number): number {
  return word >>> AST_KIND_BITS;
}

/** The value word of `kind` with `payload`. */
export function astWord(kind: number, payload: number): number {
  return (payload << AST_KIND_BITS) | kind;
}

/** The bits of an item's first word that hold its tag. */
export const AST_TAG_BITS = 8;
/** The largest tag of a record. */
export const AST_MAX_TAG = (1 << AST_TAG_BITS) - 1;
/** The largest number of fields of a shape: the bits of a record's mask. */
export const AST_MAX_FIELDS = 32 - AST_TAG_BITS;
const TAG_MASK = AST_MAX_TAG;

/** The tag of the item whose first word is `header`. */
export function astTag(header: number): number {
  return header & TAG_MASK;
}

/** The field mask of a record, or the length of a list, whose first word is `header`. */
export function astHeaderPayload(header: number): number {
  return header >>> AST_TAG_BITS;
}

/** The number of set bits of `bits`. */
export function astBitCount(bits: number): number {
  bits -= (bits >>> 1) & 0x55555555;
  bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
  return (Math.imul((bits + (bits >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24) & 0xff;
}

/** The tag of a list. */
export const AST_LIST = 0;

/**
 * The tag of a parameter record: a position in the parameter list of the
 * statement that the fragment is composed for. The printer names the
 * position when it prints, or writes the value at the position as a literal
 * when the record says so (`literal`).
 */
export const AST_PARAMETER = 1;
export const AST_PARAMETER_FIELDS = {
  /** An integer: the position in the statement's parameter list. */
  position: 0,
  /** A string: the declared type text of the dialect. Absent when the value's own type is used. */
  type: 1,
  /** A boolean: the value is a number whose literal text had a fraction or an exponent. */
  float: 2,
  /**
   * A boolean: the value prints as a literal in the statement's text and
   * has no placeholder. The value is the text of a number, a string or a
   * boolean, by the declared type. The record still holds a position and no
   * value, so two statements that differ in such a value have one structure.
   */
  literal: 3,
} as const;

/**
 * The tag of a reference record: another fragment, by the ID of its region
 * and its offset. Five words follow the record's two fields and are no value
 * words: the generation that the fragment's chunk had when the record was
 * written, and the four words of the fragment's structural hash.
 */
export const AST_REFERENCE = 2;
/** The words of a reference record: its first word, two fields, the generation and four hash words. */
export const AST_REFERENCE_WORDS = 8;
/** The word of a reference record that holds the generation of the chunk of the fragment it names. */
export const AST_REFERENCE_GENERATION = 3;
/** The first of the four words of a reference record that hold the hash of the fragment it names. */
export const AST_REFERENCE_HASH = 4;
export const AST_REFERENCE_FIELDS = {
  /** An integer: the ID of the region that holds the fragment. */
  region: 0,
  /** An integer: the region offset of the fragment. */
  offset: 1,
} as const;

/**
 * The tag of a composition record: a fragment read with the bindings of one
 * use. A record with `arguments` is a template's prepared body read with the
 * arguments of one invocation: a hole of the body reads the argument at its
 * slot index, in the environment outside the composition. A record with
 * `names` gives positions to the named parameters of the body's parsed
 * text. A hole passes a record without `arguments`, and a name passes a
 * record that does not list it, to the composition around it.
 */
export const AST_COMPOSITION = 3;
export const AST_COMPOSITION_FIELDS = {
  /** A reference record: the fragment that is read. */
  body: 0,
  /** A list with one word for each slot of the template; the word `0` is an absent argument. */
  arguments: 1,
  /**
   * A list of pairs: a string, the name of a named parameter in the body,
   * then what the name reads as in this use: an integer, its position in
   * the statement's parameter list, or a string, the name it has beside the
   * statement.
   */
  names: 2,
} as const;

/**
 * The tag of a mark record: a value with an index that the composer of the
 * statement chose, such as a nested query level whose offset a printer
 * reports. A reader reads the record as its value.
 */
export const AST_MARK = 4;
export const AST_MARK_FIELDS = {
  /** An integer: the index of the mark in the statement. */
  index: 0,
  /** The marked value. */
  value: 1,
} as const;

/** The first tag that a dialect's tag table assigns. */
export const AST_FIRST_DIALECT_TAG = 8;

/**
 * The bits of {@link AST_CHUNK_SHIFT}: a region offset or string ID is
 * `chunk << AST_CHUNK_SHIFT | local`.
 */
export const AST_CHUNK_SHIFT = 16;
/** The words of the address space of one chunk index. */
export const AST_CHUNK_SPAN = 1 << AST_CHUNK_SHIFT;

/** The index of the chunk that holds the region offset or string ID `offset`. */
export function astChunkOf(offset: number): number {
  return offset >>> AST_CHUNK_SHIFT;
}

/** The words of a fragment before its first item. */
export const AST_FRAGMENT_HEADER_WORDS = 7;
/** The word of a fragment that holds its length in words, the header included. */
export const AST_FRAGMENT_LENGTH = 0;
/** The word of a fragment that holds its {@link AST_FLAG_PARAMETER flags}. */
export const AST_FRAGMENT_FLAGS = 1;
/** The first of the four words of a fragment that hold its structural hash. */
export const AST_FRAGMENT_HASH = 2;
/** The word of a fragment that holds the value word of its root. */
export const AST_FRAGMENT_ROOT = 6;

/**
 * The fragment, or a fragment it references, holds a parameter: a parameter
 * record, or a named parameter of the dialect's parsed text, whether or not
 * a composition gives the name a position.
 */
export const AST_FLAG_PARAMETER = 1 << 0;
/** The fragment, or a fragment it references outside a composition's body, holds a hole. */
export const AST_FLAG_HOLE = 1 << 1;
/** The first flag bit that a dialect assigns. */
export const AST_FIRST_DIALECT_FLAG = 1 << 8;

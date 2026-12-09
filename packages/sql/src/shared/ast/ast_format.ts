import { murmurHash3x86_128 } from '@noemata/std/murmur_hash3.ts';
import { AST_CHUNK_HEADER } from './ast_region.ts';
import {
  AST_ABSENT_CHUNK_GENERATION,
  AST_REGION_KEPT,
  AST_REGION_SHARED,
  AST_REGION_STATE_VALUES,
  AST_SYNC_BUFFERS,
  AST_SYNC_CHUNK_VALUES,
  AST_SYNC_NONE,
  AST_SYNC_WORDS,
} from './ast_region_sync.ts';
import {
  AST_ABSENT,
  AST_BOOLEAN,
  AST_CHUNK_SHIFT,
  AST_COMPOSITION,
  AST_COMPOSITION_FIELDS,
  AST_FIRST_DIALECT_FLAG,
  AST_FIRST_DIALECT_TAG,
  AST_FLAG_HOLE,
  AST_FLAG_PARAMETER,
  AST_FRAGMENT_FLAGS,
  AST_FRAGMENT_HASH,
  AST_FRAGMENT_HEADER_WORDS,
  AST_FRAGMENT_LENGTH,
  AST_FRAGMENT_ROOT,
  AST_HOLE,
  AST_INTEGER,
  AST_KIND_BITS,
  AST_LIST,
  AST_LIST_KIND,
  AST_MARK,
  AST_MARK_FIELDS,
  AST_PARAMETER,
  AST_PARAMETER_FIELDS,
  AST_RECORD,
  AST_REFERENCE,
  AST_REFERENCE_FIELDS,
  AST_REFERENCE_GENERATION,
  AST_REFERENCE_HASH,
  AST_REFERENCE_WORDS,
  AST_STRING,
  AST_TAG_BITS,
} from './ast_words.ts';

/**
 * The constants that two builds agree on when one reads the fragments and
 * the regions that the other wrote: the kinds and the bits of a value word,
 * the format's tags with the fields of their records, the words of a
 * reference record, of a fragment header and of a chunk header, the chunk
 * shift, and the layout of the values that carry regions between threads
 * (`ast_region_sync.ts`).
 */
const AST_FORMAT = {
  kinds: [
    AST_KIND_BITS,
    AST_ABSENT,
    AST_RECORD,
    AST_LIST_KIND,
    AST_STRING,
    AST_BOOLEAN,
    AST_INTEGER,
    AST_HOLE,
  ],
  tags: [
    AST_TAG_BITS,
    AST_LIST,
    AST_PARAMETER,
    AST_REFERENCE,
    AST_COMPOSITION,
    AST_MARK,
    AST_FIRST_DIALECT_TAG,
  ],
  fields: [AST_PARAMETER_FIELDS, AST_REFERENCE_FIELDS, AST_COMPOSITION_FIELDS, AST_MARK_FIELDS],
  reference: [AST_REFERENCE_WORDS, AST_REFERENCE_GENERATION, AST_REFERENCE_HASH],
  fragment: [
    AST_FRAGMENT_HEADER_WORDS,
    AST_FRAGMENT_LENGTH,
    AST_FRAGMENT_FLAGS,
    AST_FRAGMENT_HASH,
    AST_FRAGMENT_ROOT,
    AST_FLAG_PARAMETER,
    AST_FLAG_HOLE,
    AST_FIRST_DIALECT_FLAG,
  ],
  chunk: [AST_CHUNK_SHIFT, AST_CHUNK_HEADER],
  sync: [
    AST_REGION_STATE_VALUES,
    AST_REGION_KEPT,
    AST_REGION_SHARED,
    AST_SYNC_NONE,
    AST_SYNC_BUFFERS,
    AST_SYNC_WORDS,
    AST_SYNC_CHUNK_VALUES,
    AST_ABSENT_CHUNK_GENERATION,
  ],
} as const;

/**
 * A number that two builds share exactly when they give the constants of
 * the format above and `shapes` the same content: 53 bits of the
 * MurmurHash3 x86_128 of their JSON text. `shapes` is a dialect's tag
 * table, with the name, the form, the fields and the field types of each
 * tag, or `null` for the format alone. A task that carries fragments
 * carries the number of the calling thread, and a worker compares it with
 * its own before it reads a word.
 */
export function astFormatFingerprint(shapes: unknown): number {
  const words = murmurHash3x86_128(new TextEncoder().encode(JSON.stringify([AST_FORMAT, shapes])));
  return (words[0] >>> 11) * 2 ** 32 + words[1];
}

/** The fingerprint of the format alone, which a `syncRegions` control carries. */
export const AST_REGIONS_FINGERPRINT = astFormatFingerprint(null);

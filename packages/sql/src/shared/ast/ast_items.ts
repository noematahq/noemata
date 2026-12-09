import type { ASTRegion } from './ast_region.ts';
import { astBitCount, astHeaderPayload, astTag } from './ast_words.ts';

/**
 * Reads of the stored words of one item of a region: a record or a list at
 * the region offset of its first word. `ASTReader` reads items through
 * these functions and adds the resolution of holes, references,
 * compositions and marks. A reader of a fragment that holds none of those,
 * such as the encoding of the parse of one text, needs these reads only.
 *
 * @module
 */

/** The tag of the item at `offset`: `AST_LIST` for a list. */
export function astItemTag(region: ASTRegion, offset: number): number {
  return astTag(region.word(offset));
}

/** The mask of the record at `offset`: one bit for each field that the record holds. */
export function astRecordMask(region: ASTRegion, offset: number): number {
  return astHeaderPayload(region.word(offset));
}

/**
 * The stored value word of field `field` of the record at `offset`, or `0`
 * when the record does not hold the field.
 */
export function astRecordField(region: ASTRegion, offset: number, field: number): number {
  const chunk = region.chunkAt(offset);
  const at = offset - chunk.base;
  const mask = astHeaderPayload(chunk.words[at]!);
  const bit = 1 << field;
  return (mask & bit) === 0 ? 0 : chunk.words[at + 1 + astBitCount(mask & (bit - 1))]!;
}

/**
 * The region offset of the word of field `field` of the record at
 * `offset`, or `-1` when the record does not hold the field.
 */
export function astRecordFieldPosition(region: ASTRegion, offset: number, field: number): number {
  const mask = astHeaderPayload(region.word(offset));
  const bit = 1 << field;
  return (mask & bit) === 0 ? -1 : offset + 1 + astBitCount(mask & (bit - 1));
}

/** The number of stored elements of the list at `offset`. */
export function astListLength(region: ASTRegion, offset: number): number {
  return astHeaderPayload(region.word(offset));
}

/** The stored value word of element `index` of the list at `offset`. */
export function astListElement(region: ASTRegion, offset: number, index: number): number {
  return region.word(offset + 1 + index);
}

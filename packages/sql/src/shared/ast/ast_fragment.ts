import { hashWordsHex } from '@noemata/std/murmur_hash3.ts';
import { ASTStaleFragmentError } from './ast_errors.ts';
import type { ASTRegion } from './ast_region.ts';
import {
  AST_FRAGMENT_FLAGS,
  AST_FRAGMENT_HASH,
  AST_FRAGMENT_LENGTH,
  AST_FRAGMENT_ROOT,
  astChunkOf,
} from './ast_words.ts';

const NO_TABLES: readonly string[] = [];
const NO_PLACEHOLDERS: readonly ASTFragmentPlaceholder[] = [];

/** A named parameter that a fragment reads and that no composition inside the fragment binds. */
export interface ASTFragmentPlaceholder {
  readonly name: string;
  /** The declared type text of the dialect. */
  readonly type: string;
}

/**
 * The flat encoding of one subtree of a dialect AST: a handle on the words
 * that a writer placed in a region. `packages/sql` passes the handle to the
 * dialect and does not read the words.
 *
 * A fragment starts with seven words: its length in words, its flags, the
 * four words of its structural hash, and the value word of its root.
 *
 * The handle is stale once the region frees the fragment's chunk. A reader
 * and a writer check the handle they are given with {@link check}; the
 * getters read the words without a check.
 */
export class ASTFragment {
  readonly region: ASTRegion;
  /** The region offset of the fragment's first word. */
  readonly offset: number;
  /** The generation that the fragment's chunk had when the handle was made. */
  readonly generation: number;
  /**
   * The tables that the query the fragment holds reads, without the names of
   * the CTEs in scope inside it (`referencedTables` of the composed node).
   * A dialect's composer sets them on the fragment of a closed node and of a
   * template's prepared body that it composed, so that a statement that
   * references the fragment adds them without reading the node again; a
   * name that a CTE around the reference binds is not added there.
   */
  readTables: readonly string[] = NO_TABLES;
  /**
   * The named parameters that the fragment reads and that no composition
   * inside it binds, each name once, in the order of its first occurrence.
   * A dialect's composer sets them where it sets {@link readTables}, so
   * that a statement that references the fragment binds each name at its
   * root without reading the fragment.
   */
  placeholders: readonly ASTFragmentPlaceholder[] = NO_PLACEHOLDERS;

  constructor(region: ASTRegion, offset: number) {
    this.region = region;
    this.offset = offset;
    this.generation = region.generation(astChunkOf(offset));
  }

  /** Whether the region was disposed or freed the fragment's chunk after the handle was made. */
  get stale(): boolean {
    return (
      this.region.disposed || this.region.generation(astChunkOf(this.offset)) !== this.generation
    );
  }

  /**
   * Throws `ASTStaleFragmentError` when the region freed the fragment's
   * chunk after the handle was made, and `ASTRegionDisposedError` when the
   * region is disposed.
   */
  check(): void {
    if (this.region.generation(astChunkOf(this.offset)) !== this.generation) {
      throw new ASTStaleFragmentError(this.region.id);
    }
  }

  /** The words of the fragment, its header included. */
  get length(): number {
    return this.region.word(this.offset + AST_FRAGMENT_LENGTH);
  }

  /**
   * The flags of the fragment's records and of the fragments it references:
   * the format's flags (`AST_FLAG_PARAMETER`, `AST_FLAG_HOLE`) and the flags
   * the dialect set.
   */
  get flags(): number {
    return this.region.word(this.offset + AST_FRAGMENT_FLAGS);
  }

  /** The value word of the fragment's root: a record or a list of its chunk. */
  get root(): number {
    return this.region.word(this.offset + AST_FRAGMENT_ROOT);
  }

  /**
   * The structural hash of the fragment's root as 32 hexadecimal digits,
   * built at each read; {@link hashEquals} compares two fragments without
   * the strings. The hash of a record or a list is the MurmurHash3 x86_128
   * hash of its first word and of each value it holds: a string by its
   * content, and a record, a list or a referenced fragment by its hash.
   * Equal structures have equal hashes in every region and process, whether
   * a subtree is written in the fragment or referenced, and in whatever
   * order the items were written.
   */
  get hash(): string {
    const chunk = this.region.chunkAt(this.offset);
    return hashWordsHex(chunk.words, this.offset - chunk.base + AST_FRAGMENT_HASH);
  }

  /** Whether this fragment and `other` have the same structural hash; see {@link hash}. */
  hashEquals(other: ASTFragment): boolean {
    const chunk = this.region.chunkAt(this.offset);
    const otherChunk = other.region.chunkAt(other.offset);
    const at = this.offset - chunk.base + AST_FRAGMENT_HASH;
    const otherAt = other.offset - otherChunk.base + AST_FRAGMENT_HASH;
    for (let word = 0; word < 4; word++) {
      if (chunk.words[at + word] !== otherChunk.words[otherAt + word]) {
        return false;
      }
    }
    return true;
  }
}

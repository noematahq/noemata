import { ASTRegionDisposedError, DuplicateASTRegionError } from '../ast/ast_errors.ts';
import type { ASTFragment } from '../ast/ast_fragment.ts';
import { ASTReader } from '../ast/ast_reader.ts';
import type { ASTRegion } from '../ast/ast_region.ts';
import {
  AST_COMPOSITION,
  AST_FRAGMENT_ROOT,
  AST_HOLE,
  AST_INTEGER,
  AST_LIST_KIND,
  AST_RECORD,
  AST_REFERENCE,
  AST_STRING,
  AST_TRUE,
  astChunkOf,
  astHeaderPayload,
  astKind,
  astPayload,
  astTag,
} from '../ast/ast_words.ts';
import {
  cursorEnvironment,
  cursorOf,
  cursorPosition,
  cursorRegion,
  NO_CURSOR,
  type Cursor,
} from './cursor.ts';

/**
 * Reads the fragments of one statement through cursors. The position of a
 * cursor is the region offset of the word that holds a value: a field word
 * of a record, an element word of a list, or the root word of a fragment.
 * The word can hold a hole, a reference record, a composition record or a
 * mark record; every read follows these to the value they stand for, in the
 * region and the environment that the value is read in, and a cursor of a
 * part of that value addresses a word there. A cursor therefore still
 * addresses a hole or a reference after its value was read, which
 * {@link indirect} reports.
 *
 * An `ASTReader` resolves every word (`resolveAt`): a hole reads the
 * argument at its slot index in the innermost composition of its environment
 * that holds arguments, a hole that no composition fills reads as itself,
 * and a composition record has one environment for each environment it is
 * read in. The reader and the spliced lists last as long as the object,
 * which serves one planning.
 */
export class ASTCursors {
  readonly regions: readonly ASTRegion[];
  readonly #reader: ASTReader;
  /**
   * The elements of each list that a hole splices elements into or leaves
   * elements out of, by the cursor of the list. {@link length} fills it.
   */
  readonly #spliced = new Map<Cursor, Cursor[]>();
  /**
   * The cursor that {@link open} read last, the value it read, and whether
   * the read followed a hole, a reference or a composition.
   */
  #last: Cursor = NO_CURSOR;
  #word = 0;
  #region = 0;
  #environment = 0;
  #position = 0;
  #followed = false;
  /** The list that records indirect reads, or `null` (see {@link watch}). */
  #watch: Cursor[] | null = null;
  /**
   * The generation that the statement names for each chunk this reading
   * entered, by region index and chunk index. A reading enters a chunk
   * through the root of the statement, whose handle holds the generation,
   * or through a reference record, which holds it.
   */
  readonly #entered: (number[] | undefined)[] = [];

  /**
   * @throws ASTRegionDisposedError when a region of `regions` is disposed.
   * @throws DuplicateASTRegionError when two of `regions` have one ID.
   */
  constructor(regions: readonly ASTRegion[]) {
    for (const region of regions) {
      if (region.disposed) {
        throw new ASTRegionDisposedError(region.id);
      }
    }
    this.regions = regions;
    this.#reader = new ASTReader(regions);
  }

  /**
   * The cursor of the root of `fragment`, outside every composition.
   *
   * @throws ASTStaleFragmentError when the region freed the fragment's chunk
   * after the handle was made.
   * @throws UnknownASTRegionError when the statement does not list the
   * fragment's region.
   */
  root(fragment: ASTFragment): Cursor {
    fragment.check();
    const region = this.#reader.regionIndex(fragment.region.id);
    if (this.regions[region] !== fragment.region) {
      throw new DuplicateASTRegionError(fragment.region.id);
    }
    (this.#entered[region] ??= [])[astChunkOf(fragment.offset)] = fragment.generation;
    return cursorOf(0, region, fragment.offset + AST_FRAGMENT_ROOT);
  }

  /**
   * Starts and stops the record of indirect reads. While `into` is a list,
   * every read of a word that holds a hole, a reference record or a
   * composition record appends the cursor of that word to it: a read
   * through {@link open} and the readers built on it, and the count of such
   * a word as an element by {@link length}. `null` stops the record.
   */
  watch(into: Cursor[] | null): void {
    this.#watch = into;
  }

  /**
   * The value word that `cursor` reads: a string, a boolean, an integer, a
   * list, a record of a dialect tag or the parameter tag, `0` for an absent
   * value, or a hole word for a hole that no composition binds.
   */
  open(cursor: Cursor): number {
    if (cursor === this.#last) {
      if (this.#followed) {
        this.#watch?.push(cursor);
      }
      return this.#word;
    }
    if (cursor === NO_CURSOR) {
      return 0;
    }
    const reader = this.#reader;
    const region = cursorRegion(cursor);
    const position = cursorPosition(cursor);
    const word = reader.resolveAt(region, cursorEnvironment(cursor), position);
    const followed = reader.followed;
    if (
      reader.position !== -1 &&
      (reader.region !== region || astChunkOf(reader.position) !== astChunkOf(position))
    ) {
      const chunk = astChunkOf(reader.position);
      const entered = (this.#entered[reader.region] ??= []);
      if (entered[chunk] === undefined) {
        entered[chunk] = this.regions[reader.region]!.generation(chunk);
        // The reference record that led here names the generation and each
        // resolution compares the chunk with it, so a generation read
        // between two resolutions that pass is the named one.
        reader.resolveAt(region, cursorEnvironment(cursor), position);
      }
    }
    this.#last = cursor;
    this.#word = word;
    this.#region = reader.region;
    this.#environment = reader.environment;
    this.#position = reader.position;
    this.#followed = followed;
    if (followed) {
      this.#watch?.push(cursor);
    }
    return word;
  }

  /**
   * The position in the statement's parameter list of the named parameter
   * `name` of the record that `cursor` reads, which a composition around the
   * record gives it (`ASTReader.boundPosition`); -1 when none does.
   */
  boundPosition(cursor: Cursor, name: string): number {
    this.open(cursor);
    return this.#reader.boundPosition(this.#environment, name);
  }

  /**
   * The cursor of the word that holds the value `cursor` reads, behind every
   * hole, reference and composition: `cursor` itself when its word holds the
   * value. `NO_CURSOR` when `cursor` reads no value.
   */
  direct(cursor: Cursor): Cursor {
    return this.open(cursor) === 0
      ? NO_CURSOR
      : cursorOf(this.#environment, this.#region, this.#position);
  }

  /** The tag of the record that `cursor` reads; -1 when it reads no record. */
  tag(cursor: Cursor): number {
    const word = this.open(cursor);
    return astKind(word) === AST_RECORD
      ? astTag(this.regions[this.#region]!.word(astPayload(word)))
      : -1;
  }

  /** Whether `cursor` reads a hole that no composition binds. */
  unbound(cursor: Cursor): boolean {
    return astKind(this.open(cursor)) === AST_HOLE;
  }

  /**
   * The cursor of field `field` of the record that `cursor` reads, or
   * `NO_CURSOR` when the record does not hold the field. A field that holds
   * a hole has a cursor whatever the hole reads; see {@link optional}.
   */
  child(cursor: Cursor, field: number): Cursor {
    const word = this.open(cursor);
    if (astKind(word) !== AST_RECORD) {
      return NO_CURSOR;
    }
    const region = this.#region;
    const slot = this.#reader.fieldPosition(region, astPayload(word), field);
    return slot === -1 ? NO_CURSOR : cursorOf(this.#environment, region, slot);
  }

  /** The cursor of field `field` of the record that `cursor` reads, or `NO_CURSOR` when the field reads no value. */
  optional(cursor: Cursor, field: number): Cursor {
    const child = this.child(cursor, field);
    return child === NO_CURSOR || this.open(child) === 0 ? NO_CURSOR : child;
  }

  /** The string that `cursor` reads, or `undefined` when it reads another value. */
  string(cursor: Cursor): string | undefined {
    if (cursor === NO_CURSOR) {
      return undefined;
    }
    const word = this.open(cursor);
    return astKind(word) === AST_STRING
      ? this.regions[this.#region]!.text(astPayload(word))
      : undefined;
  }

  /** The string in field `field` of the record that `cursor` reads, or `undefined` without one. */
  text(cursor: Cursor, field: number): string | undefined {
    return this.string(this.child(cursor, field));
  }

  /** Whether field `field` of the record that `cursor` reads holds `true`. */
  flag(cursor: Cursor, field: number): boolean {
    const child = this.child(cursor, field);
    return child !== NO_CURSOR && this.open(child) === AST_TRUE;
  }

  /** The integer in field `field` of the record that `cursor` reads, or `undefined` without one. */
  integer(cursor: Cursor, field: number): number | undefined {
    const child = this.child(cursor, field);
    if (child === NO_CURSOR) {
      return undefined;
    }
    const word = this.open(child);
    return astKind(word) === AST_INTEGER ? astPayload(word) : undefined;
  }

  /**
   * The number of elements of the list that `list` reads; 0 when it reads
   * no list. An element that is a hole whose argument is a list contributes
   * the elements of that list, and an element that reads no value, behind a
   * hole, a reference or a composition, contributes nothing, as in
   * `ASTReader.elements`. Call it before {@link element} reads the list.
   */
  length(list: Cursor): number {
    if (list === NO_CURSOR) {
      return 0;
    }
    const word = this.open(list);
    if (astKind(word) !== AST_LIST_KIND) {
      return 0;
    }
    const region = this.#region;
    const holder = this.regions[region]!;
    const offset = astPayload(word);
    const stored = astHeaderPayload(holder.word(offset));
    const environment = this.#environment;
    const watch = this.#watch;
    if (watch !== null) {
      // The count depends on each of these elements, whether a later read opens it or not.
      for (let index = 0; index < stored; index++) {
        if (isIndirect(holder, holder.word(offset + 1 + index))) {
          watch.push(cursorOf(environment, region, offset + 1 + index));
        }
      }
    }
    if (this.#spliced.size > 0) {
      const known = this.#spliced.get(list);
      if (known !== undefined) {
        return known.length;
      }
    }
    for (let index = 0; index < stored; index++) {
      const element = holder.word(offset + 1 + index);
      // Outside every composition a hole reads as itself, which is one element.
      if (isIndirect(holder, element) && (environment !== 0 || astKind(element) !== AST_HOLE)) {
        const elements: Cursor[] = [];
        this.#splice(list, elements);
        this.#spliced.set(list, elements);
        return elements.length;
      }
    }
    return stored;
  }

  /** Appends the elements of the list that `list` reads to `into` (see {@link length}). */
  #splice(list: Cursor, into: Cursor[]): void {
    const word = this.open(list);
    const region = this.#region;
    const environment = this.#environment;
    const holder = this.regions[region]!;
    const offset = astPayload(word);
    const stored = astHeaderPayload(holder.word(offset));
    for (let index = 0; index < stored; index++) {
      const element = cursorOf(environment, region, offset + 1 + index);
      const value = this.open(element);
      if (value === 0) {
        continue;
      }
      if (
        astKind(holder.word(offset + 1 + index)) === AST_HOLE &&
        astKind(value) === AST_LIST_KIND
      ) {
        this.#splice(element, into);
      } else {
        into.push(element);
      }
    }
  }

  /** The cursor of element `index` of the list that `list` reads. */
  element(list: Cursor, index: number): Cursor {
    if (this.#spliced.size > 0) {
      const elements = this.#spliced.get(list);
      if (elements !== undefined) {
        return elements[index]!;
      }
    }
    const word = this.open(list);
    return cursorOf(this.#environment, this.#region, astPayload(word) + 1 + index);
  }

  /**
   * Whether the word at `cursor` holds a hole, a reference record or a
   * composition record, before any of them is read through.
   */
  indirect(cursor: Cursor): boolean {
    if (cursor === NO_CURSOR) {
      return false;
    }
    const holder = this.regions[cursorRegion(cursor)]!;
    return isIndirect(holder, holder.word(cursorPosition(cursor)));
  }

  /**
   * Whether the word at `cursor`, which {@link indirect} holds for, reads
   * one record: not a list, and not an absent value.
   */
  readsRecord(cursor: Cursor): boolean {
    return astKind(this.open(cursor)) === AST_RECORD;
  }

  /** The region that holds the word at `cursor`. */
  region(cursor: Cursor): ASTRegion {
    return this.regions[cursorRegion(cursor)]!;
  }

  /** The index of the chunk that holds the word at `cursor`. */
  chunk(cursor: Cursor): number {
    return astChunkOf(cursorPosition(cursor));
  }

  /**
   * The generation that the statement names for the chunk of the word at
   * `cursor`, which the chunk had when this reading entered it.
   */
  enteredGeneration(cursor: Cursor): number {
    const chunk = astChunkOf(cursorPosition(cursor));
    return (
      this.#entered[cursorRegion(cursor)]?.[chunk] ??
      this.regions[cursorRegion(cursor)]!.generation(chunk)
    );
  }

  /** The cursor of the same word outside every composition. */
  detached(cursor: Cursor): Cursor {
    return cursorOf(0, cursorRegion(cursor), cursorPosition(cursor));
  }

  /**
   * The position of the word at `cursor`, when it lies in the region and
   * the environment of `head`; -1 otherwise.
   */
  local(head: Cursor, cursor: Cursor): number {
    return cursorRegion(cursor) === cursorRegion(head) &&
      cursorEnvironment(cursor) === cursorEnvironment(head)
      ? cursorPosition(cursor)
      : -1;
  }

  /** The cursor of the word at `position` in the region and the environment of `head`. */
  at(head: Cursor, position: number): Cursor {
    return cursorOf(cursorEnvironment(head), cursorRegion(head), position);
  }
}

/** Whether the stored word `word` of `region` holds a hole, a reference record or a composition record. */
function isIndirect(region: ASTRegion, word: number): boolean {
  const kind = astKind(word);
  if (kind === AST_HOLE) {
    return true;
  }
  if (kind !== AST_RECORD) {
    return false;
  }
  const tag = astTag(region.word(astPayload(word)));
  return tag === AST_REFERENCE || tag === AST_COMPOSITION;
}

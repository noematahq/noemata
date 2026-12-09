import {
  DuplicateASTRegionError,
  ASTStaleFragmentError,
  UnfilledASTHoleError,
  UnknownASTRegionError,
} from './ast_errors.ts';
import type { ASTFragment } from './ast_fragment.ts';
import {
  astItemTag,
  astListElement,
  astListLength,
  astRecordField,
  astRecordFieldPosition,
} from './ast_items.ts';
import type { ASTRegion } from './ast_region.ts';
import {
  AST_BOOLEAN,
  AST_COMPOSITION,
  AST_COMPOSITION_FIELDS,
  AST_FRAGMENT_FLAGS,
  AST_FRAGMENT_ROOT,
  AST_HOLE,
  AST_INTEGER,
  AST_LIST_KIND,
  AST_MARK,
  AST_MARK_FIELDS,
  AST_RECORD,
  AST_REFERENCE,
  AST_REFERENCE_FIELDS,
  AST_REFERENCE_GENERATION,
  AST_STRING,
  AST_TRUE,
  astKind,
  astPayload,
} from './ast_words.ts';

/** The numbers a frame takes in {@link ASTReader}'s frame list. */
const FRAME_SIZE = 4;

/** The slots of a reader's first index of its frames; the index doubles when half of its slots are taken. */
const FIRST_INDEX_SLOTS = 32;

/** What {@link ASTReader}'s search for an argument returns when no composition of the environment holds arguments. */
const UNFILLED = -2;

/** The slot before which the search for a frame starts in an index of `slots` slots. */
function frameSlot(region: number, offset: number, environment: number, slots: number): number {
  const mixed = Math.imul(offset ^ Math.imul(environment, 0x9e3779b1) ^ (region << 27), 0x85ebca6b);
  return (mixed ^ (mixed >>> 15)) & (slots - 1);
}

/**
 * Reads the fragments of one statement in place. Every read takes and
 * returns integers:
 *
 * - a region is its index in {@link regions};
 * - an item, a record or a list, is the region offset of its first word;
 * - a value is a value word (`ast_words.ts`);
 * - an environment is the index of an entered composition, and `0` outside
 *   every composition.
 *
 * {@link tag}, {@link field}, {@link length} and {@link element} read the
 * words of an item as they are stored. A stored value word can be a hole, a
 * reference record or a composition record. {@link resolve} follows these
 * to the value a consumer reads: a string, a boolean, an integer, a list,
 * or a record of a dialect tag or the parameter tag. It returns the value
 * word and leaves the region and the environment of the value in
 * {@link region} and {@link environment}, where they stay until the next
 * call that sets them. {@link resolveAt} resolves the word at a region offset
 * and also leaves the offset of the word that holds the value in
 * {@link position}.
 *
 * A composition record has one environment for each environment it is read
 * in: {@link enter} returns the same index however often and in whatever
 * order the record is entered, so two reads of one value have equal
 * environments.
 *
 * A hole reads the argument at its slot index in the innermost composition
 * of its environment that holds arguments. The argument is read in the
 * region of the composition record and in the environment outside the
 * composition. An absent argument, and an argument list shorter than the
 * slot index, read as the word `0`.
 *
 * A named parameter of parsed text reads its position in the statement's
 * parameter list from the innermost composition of its environment that
 * lists its name ({@link boundPosition}).
 *
 * The regions of a reader have distinct IDs. {@link root} and {@link follow}
 * throw `ASTStaleFragmentError` for a fragment whose chunk was freed after
 * the fragment or the reference to it was written, and a read of a disposed
 * region throws `ASTRegionDisposedError`.
 */
export class ASTReader {
  readonly regions: readonly ASTRegion[];
  /** The region index of the value that the last resolving call returned. */
  region = 0;
  /** The environment of the value that the last resolving call returned. */
  environment = 0;
  /**
   * The index of the innermost mark record that the last {@link resolve}
   * read through, or `-1` when it read through none.
   */
  mark = -1;
  /**
   * The region offset of the word that holds the value that the last
   * {@link resolveAt} returned, in the region {@link region}: the word of an
   * argument list for a hole, the root word of the target for a reference
   * and for the body of a composition, the value field for a mark, and the
   * offset that was read when nothing was followed. It is `-1` for an
   * argument that the argument list is too short to hold. {@link resolve}
   * and {@link follow} set it too.
   */
  position = -1;
  /**
   * Whether the last resolving call read through a hole, a reference record
   * or a composition record, directly or behind mark records. A hole that no
   * composition fills counts, although {@link resolveAt} reads it as itself.
   */
  followed = false;
  /**
   * The entered compositions: for environment `e`, four numbers from
   * `(e - 1) * FRAME_SIZE`: the region index and the offset of the
   * composition record, the offset of its argument list or `0` when it has
   * none, and the environment outside it. The list gains one frame for each
   * pair of a composition record and an outer environment that the reader
   * enters, and lasts as long as the reader, which is one read of a
   * statement.
   */
  readonly #frames: number[] = [];
  /**
   * An index of {@link #frames} by composition record and outer environment:
   * an open-addressed table whose slots hold an environment or `0`.
   * {@link enter} reads it to return the environment that a composition
   * already has. It holds one entry for each frame, is `null` until the
   * reader enters a composition, and lasts as long as the reader.
   */
  #index: Int32Array | null = null;
  /** The region ID that {@link regionIndex} was last asked for, and its index. */
  #lastID = -1;
  #lastIndex = -1;

  /** Throws `DuplicateASTRegionError` when two of `regions` have one ID. */
  constructor(regions: readonly ASTRegion[]) {
    this.regions = regions;
    for (let index = 1; index < regions.length; index++) {
      const region = regions[index]!;
      for (let before = 0; before < index; before++) {
        if (regions[before]!.id === region.id && regions[before] !== region) {
          throw new DuplicateASTRegionError(region.id);
        }
      }
    }
  }

  /** The index in {@link regions} of the region with the ID `id`. */
  regionIndex(id: number): number {
    if (id === this.#lastID) {
      return this.#lastIndex;
    }
    const regions = this.regions;
    for (let index = 0; index < regions.length; index++) {
      if (regions[index]!.id === id) {
        this.#lastID = id;
        this.#lastIndex = index;
        return index;
      }
    }
    throw new UnknownASTRegionError(id);
  }

  /** The tag of the item at `offset`: `AST_LIST` for a list. */
  tag(region: number, offset: number): number {
    return astItemTag(this.regions[region]!, offset);
  }

  /** The stored value word of field `field` of the record at `offset`, or `0` when the record does not hold the field. */
  field(region: number, offset: number, field: number): number {
    return astRecordField(this.regions[region]!, offset, field);
  }

  /**
   * The region offset of the word of field `field` of the record at
   * `offset`, or `-1` when the record does not hold the field.
   */
  fieldPosition(region: number, offset: number, field: number): number {
    return astRecordFieldPosition(this.regions[region]!, offset, field);
  }

  /** The number of stored elements of the list at `offset`. */
  length(region: number, offset: number): number {
    return astListLength(this.regions[region]!, offset);
  }

  /** The stored value word of element `index` of the list at `offset`. */
  element(region: number, offset: number, index: number): number {
    return astListElement(this.regions[region]!, offset, index);
  }

  /** The string of the string word `word` of `region`. */
  text(region: number, word: number): string {
    return this.regions[region]!.text(astPayload(word));
  }

  /** The flags of the fragment at `offset`. */
  flags(region: number, offset: number): number {
    return this.regions[region]!.word(offset + AST_FRAGMENT_FLAGS);
  }

  /**
   * The stored root word of the fragment that the reference record at
   * `offset` names. Sets {@link region} to the region of that fragment,
   * {@link environment} to `environment` and {@link position} to the offset
   * of the root word. Throws `ASTStaleFragmentError`
   * when the generation of the fragment's chunk is not the generation that
   * the record holds.
   */
  follow(region: number, offset: number, environment: number): number {
    const chunk = this.regions[region]!.chunkAt(offset);
    // A reference record holds both of its fields, so each is at its field index.
    const at = offset - chunk.base + 1;
    const target = this.regionIndex(astPayload(chunk.words[at + AST_REFERENCE_FIELDS.region]!));
    const targetOffset = astPayload(chunk.words[at + AST_REFERENCE_FIELDS.offset]!);
    const targetRegion = this.regions[target]!;
    const targetChunk = targetRegion.chunkAt(targetOffset);
    if (targetChunk.generation !== chunk.words[at - 1 + AST_REFERENCE_GENERATION]) {
      throw new ASTStaleFragmentError(targetRegion.id);
    }
    this.region = target;
    this.environment = environment;
    this.position = targetOffset + AST_FRAGMENT_ROOT;
    return targetChunk.words[targetOffset - targetChunk.base + AST_FRAGMENT_ROOT]!;
  }

  /**
   * Enters the composition record at `offset`, read in `environment`, and
   * returns the environment in which its body is read. The body is the
   * field `AST_COMPOSITION_FIELDS.body` of the record. A record entered
   * again in the same environment returns the environment it has.
   */
  enter(region: number, offset: number, environment: number): number {
    const frames = this.#frames;
    const index = (this.#index ??= new Int32Array(FIRST_INDEX_SLOTS));
    let slot = frameSlot(region, offset, environment, index.length);
    for (;;) {
      const entered = index[slot]!;
      if (entered === 0) {
        break;
      }
      const frame = (entered - 1) * FRAME_SIZE;
      if (
        frames[frame] === region &&
        frames[frame + 1] === offset &&
        frames[frame + 3] === environment
      ) {
        return entered;
      }
      slot = (slot + 1) & (index.length - 1);
    }
    frames.push(
      region,
      offset,
      astPayload(this.field(region, offset, AST_COMPOSITION_FIELDS.arguments)),
      environment,
    );
    const entered = frames.length / FRAME_SIZE;
    index[slot] = entered;
    if (entered * 2 > index.length) {
      this.#growIndex();
    }
    return entered;
  }

  /** Doubles {@link #index} and places every frame in it again. */
  #growIndex(): void {
    const frames = this.#frames;
    const index = new Int32Array(this.#index!.length * 2);
    for (let frame = 0; frame < frames.length; frame += FRAME_SIZE) {
      let slot = frameSlot(frames[frame]!, frames[frame + 1]!, frames[frame + 3]!, index.length);
      while (index[slot] !== 0) {
        slot = (slot + 1) & (index.length - 1);
      }
      index[slot] = frame / FRAME_SIZE + 1;
    }
    this.#index = index;
  }

  /**
   * The region offset of the argument word for slot `slot` in the innermost
   * composition of `environment` that holds arguments: `-1` when its
   * argument list is too short to hold the slot, and {@link UNFILLED} when
   * no composition of the environment holds arguments. Sets {@link region}
   * and {@link environment} to the region and the environment the argument
   * is read in, unless it returns {@link UNFILLED}.
   */
  #argumentPosition(environment: number, slot: number): number {
    const frames = this.#frames;
    while (environment !== 0) {
      const frame = (environment - 1) * FRAME_SIZE;
      const list = frames[frame + 2]!;
      environment = frames[frame + 3]!;
      if (list !== 0) {
        const region = frames[frame]!;
        this.region = region;
        this.environment = environment;
        return slot < this.length(region, list) ? list + 1 + slot : -1;
      }
    }
    return UNFILLED;
  }

  /**
   * The stored value word of the argument for slot `slot` in the innermost
   * composition of `environment` that holds arguments, or `0` when the
   * argument is absent. Sets {@link region} and {@link environment} to the
   * region and the environment the argument is read in. Throws
   * `UnfilledASTHoleError` when no composition of the environment holds
   * arguments.
   */
  argument(environment: number, slot: number): number {
    const position = this.#argumentPosition(environment, slot);
    if (position === UNFILLED) {
      throw new UnfilledASTHoleError(slot);
    }
    return position === -1 ? 0 : this.regions[this.region]!.word(position);
  }

  /**
   * The stored value word that `name` reads as in `environment`, or `0`
   * when no composition lists the name. The innermost composition that
   * lists the name pairs it with a word. A position ends the search, and a
   * new name continues it outside that composition under the new name, so
   * a name that a level renames reads the position that the root of the
   * statement gives the new name. A hole in place of the word reads its
   * argument in the environment that the composition is read in, as a
   * prepared body binds a name to a value that each use places. Sets
   * {@link region} to the region of the word.
   */
  #binding(environment: number, name: string): number {
    const frames = this.#frames;
    let found = 0;
    let foundRegion = 0;
    search: while (environment !== 0) {
      const frame = (environment - 1) * FRAME_SIZE;
      const region = frames[frame]!;
      environment = frames[frame + 3]!;
      const names = this.field(region, frames[frame + 1]!, AST_COMPOSITION_FIELDS.names);
      if (names === 0) {
        continue;
      }
      const list = astPayload(names);
      const length = this.length(region, list);
      for (let index = 0; index < length; index += 2) {
        if (this.text(region, this.element(region, list, index)) === name) {
          found = this.element(region, list, index + 1);
          foundRegion = region;
          if (astKind(found) === AST_HOLE) {
            const argument = this.#argumentPosition(environment, astPayload(found));
            if (argument === UNFILLED) {
              throw new UnfilledASTHoleError(astPayload(found));
            }
            foundRegion = this.region;
            found = argument === -1 ? 0 : this.regions[foundRegion]!.word(argument);
          }
          if (astKind(found) !== AST_STRING) {
            break search;
          }
          name = this.text(region, found);
          continue search;
        }
      }
    }
    if (found !== 0) {
      this.region = foundRegion;
    }
    return found;
  }

  /**
   * The position in the statement's parameter list that the innermost
   * composition of `environment` that lists `name` gives it, or `-1` when no
   * composition lists the name or the composition gives it another name.
   */
  boundPosition(environment: number, name: string): number {
    const word = this.#binding(environment, name);
    return astKind(word) === AST_INTEGER ? astPayload(word) : -1;
  }

  /**
   * The name that the named parameter `name`, read in `environment`, has
   * beside the statement: the name that the innermost composition that
   * lists `name` gives it, and otherwise `name`.
   */
  boundName(environment: number, name: string): string {
    const word = this.#binding(environment, name);
    return astKind(word) === AST_STRING ? this.text(this.region, word) : name;
  }

  /**
   * The value that the stored word `word`, read in `region` and
   * `environment`, stands for: a hole reads its argument, a reference record
   * the root of its fragment, a composition record its body in the entered
   * environment, and a mark record its value, until the word is none of
   * these. Returns `0` for an absent value. Sets {@link region},
   * {@link environment} and {@link mark}, and sets {@link position} to `-1`
   * when it follows nothing. Throws `UnfilledASTHoleError` for a hole that
   * no composition of the environment fills.
   */
  resolve(region: number, environment: number, word: number): number {
    return this.#resolve(region, environment, word, -1, false);
  }

  /**
   * The value that the stored word at the region offset `position`, read in
   * `region` and `environment`, stands for; see {@link resolve}. Sets
   * {@link position} to the offset of the word that holds the value, in the
   * region that {@link region} names.
   *
   * A hole that no composition of the environment fills is a value of this
   * read: the hole's own word, at the position of the hole. A reader of a
   * prepared body outside every composition reads its holes this way.
   */
  resolveAt(region: number, environment: number, position: number): number {
    return this.#resolve(region, environment, this.regions[region]!.word(position), position, true);
  }

  #resolve(
    region: number,
    environment: number,
    word: number,
    position: number,
    unfilled: boolean,
  ): number {
    let mark = -1;
    let followed = false;
    for (;;) {
      const kind = astKind(word);
      if (kind === AST_HOLE) {
        followed = true;
        const argument = this.#argumentPosition(environment, astPayload(word));
        if (argument === UNFILLED) {
          if (unfilled) {
            break;
          }
          throw new UnfilledASTHoleError(astPayload(word));
        }
        region = this.region;
        environment = this.environment;
        position = argument;
        word = argument === -1 ? 0 : this.regions[region]!.word(argument);
        continue;
      }
      if (kind === AST_RECORD) {
        const offset = astPayload(word);
        const tag = this.tag(region, offset);
        if (tag === AST_REFERENCE) {
          followed = true;
          word = this.follow(region, offset, environment);
          region = this.region;
          position = this.position;
          continue;
        }
        if (tag === AST_COMPOSITION) {
          followed = true;
          environment = this.enter(region, offset, environment);
          position = this.fieldPosition(region, offset, AST_COMPOSITION_FIELDS.body);
          word = this.regions[region]!.word(position);
          continue;
        }
        if (tag === AST_MARK) {
          mark = astPayload(
            this.resolve(region, environment, this.field(region, offset, AST_MARK_FIELDS.index)),
          );
          position = this.fieldPosition(region, offset, AST_MARK_FIELDS.value);
          word = this.regions[region]!.word(position);
          continue;
        }
      }
      break;
    }
    this.region = region;
    this.environment = environment;
    this.mark = mark;
    this.position = position;
    this.followed = followed;
    return word;
  }

  /**
   * The resolved root of `fragment` outside every composition; see
   * {@link resolve}. Throws `ASTStaleFragmentError` when the region of
   * `fragment` freed its chunk.
   */
  root(fragment: ASTFragment): number {
    fragment.check();
    const region = this.regionIndex(fragment.region.id);
    if (this.regions[region] !== fragment.region) {
      throw new DuplicateASTRegionError(fragment.region.id);
    }
    return this.resolve(region, 0, fragment.root);
  }

  /** The resolved value of field `field` of the record at `offset`; see {@link resolve}. */
  value(region: number, offset: number, environment: number, field: number): number {
    return this.resolve(region, environment, this.field(region, offset, field));
  }

  /** Whether field `field` of the record at `offset` resolves to a value. */
  has(region: number, offset: number, environment: number, field: number): boolean {
    const stored = this.field(region, offset, field);
    return stored !== 0 && this.resolve(region, environment, stored) !== 0;
  }

  /** The string that field `field` of the record at `offset` resolves to, or `undefined` when it is absent. */
  string(region: number, offset: number, environment: number, field: number): string | undefined {
    const word = this.value(region, offset, environment, field);
    return astKind(word) === AST_STRING ? this.text(this.region, word) : undefined;
  }

  /** Whether field `field` of the record at `offset` resolves to `true`. */
  boolean(region: number, offset: number, environment: number, field: number): boolean {
    const stored = this.field(region, offset, field);
    return (
      stored === AST_TRUE ||
      (astKind(stored) !== AST_BOOLEAN &&
        stored !== 0 &&
        this.resolve(region, environment, stored) === AST_TRUE)
    );
  }

  /** The integer that field `field` of the record at `offset` resolves to, or `undefined` when it is absent. */
  integer(region: number, offset: number, environment: number, field: number): number | undefined {
    const word = this.value(region, offset, environment, field);
    return astKind(word) === AST_INTEGER ? astPayload(word) : undefined;
  }

  /**
   * Appends the resolved elements of the list word `list`, read in `region`
   * and `environment`, to `into`: three numbers for each element, its region
   * index, its resolved value word and its environment. An element that is a
   * hole whose argument resolves to a list contributes the elements of that
   * list, and an element that resolves to an absent value contributes
   * nothing. `list` may be `0`, which appends nothing.
   */
  elements(region: number, environment: number, list: number, into: number[]): number[] {
    if (list !== 0) {
      this.#append(region, environment, list, into);
    }
    return into;
  }

  #append(region: number, environment: number, list: number, into: number[]): void {
    const offset = astPayload(list);
    const length = this.length(region, offset);
    for (let index = 0; index < length; index++) {
      const stored = this.element(region, offset, index);
      const word = this.resolve(region, environment, stored);
      if (word === 0) {
        continue;
      }
      const wordRegion = this.region;
      const wordEnvironment = this.environment;
      if (astKind(stored) === AST_HOLE && astKind(word) === AST_LIST_KIND) {
        this.#append(wordRegion, wordEnvironment, word, into);
      } else {
        into.push(wordRegion, word, wordEnvironment);
      }
    }
  }
}

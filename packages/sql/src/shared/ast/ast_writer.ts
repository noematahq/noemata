import { hashBytes128Into } from '@noemata/std/murmur_hash3.ts';
import { ASTCapacityError, ASTDetachedRegionError } from './ast_errors.ts';
import { ASTFragment } from './ast_fragment.ts';
import { stringWords, type ASTRegion } from './ast_region.ts';
import {
  AST_COMPOSITION,
  AST_COMPOSITION_FIELDS,
  AST_FALSE,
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
  AST_MAX_FIELDS,
  AST_MAX_PAYLOAD,
  AST_MAX_TAG,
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
  AST_TRUE,
  astBitCount,
  astHeaderPayload,
  astKind,
  astPayload,
  astTag,
  astWord,
} from './ast_words.ts';

/**
 * Writes fragments into a region.
 *
 * A writer builds one fragment as a draft in a module buffer and copies it
 * into the region when the draft is finished, so the fragment is placed in
 * one chunk whatever its size, and no reader sees a fragment that is not
 * complete. The module buffer holds a stack of drafts: building a fragment
 * can build another fragment, in this region or in another, before it
 * continues.
 *
 * The value words that the methods return name items of the draft. They are
 * valid until the draft is finished and only for that draft.
 *
 * A method throws `ASTCapacityError` for a value that the format cannot
 * store: a number that is no unsigned integer or is too large, a tag, a
 * field or an element that the item does not have.
 *
 * The structural hash of a fragment is the hash of its root (see
 * `ASTFragment.hash`), computed from the draft when it is finished. The
 * same hash function hashes the own text of a query node (`key_text.ts`).
 *
 * @module
 */

const INITIAL_DRAFT_WORDS = 1 << 12;
/** The largest draft buffer kept once no draft is open; a larger one is replaced. */
const RETAINED_DRAFT_WORDS = 1 << 16;
const INITIAL_HASHED_WORDS = 1 << 8;
/** The largest {@link hashed} buffer kept once no draft is open; a larger one is replaced. */
const RETAINED_HASHED_WORDS = 1 << 12;
/** The most entries of {@link stringIDs} kept once a fragment is finished. */
const RETAINED_STRING_IDS = 1 << 10;

let draft = new Int32Array(INITIAL_DRAFT_WORDS);
/** The end of the innermost draft's words. */
let end = 0;
/** The strings of the open drafts; a string word of a draft holds an index from {@link textStart}. */
const texts: string[] = [];
/** The start of the innermost draft in {@link draft} and {@link texts}, and its flags. */
let start = 0;
let textStart = 0;
let flags = 0;
/** The start values and flags of each enclosing draft. */
const enclosing: number[] = [];
/** The string ID of each string of the draft that is being finished. */
const stringIDs: number[] = [];
/** The hash that {@link hashItem} computed last. */
const hash = new Uint32Array(4);
/** The words that one item's hash covers, written by {@link hashItem} for one item at a time. */
let hashed = new Int32Array(INITIAL_HASHED_WORDS);
let hashedBytes = new Uint8Array(hashed.buffer);
/** The hashes of the children of the items that {@link hashItem} is hashing, four words each. */
const childHashes: number[] = [];

function take(count: number): number {
  const at = end;
  if (at + count > draft.length) {
    grow(at + count);
  }
  draft.fill(0, at, at + count);
  end = at + count;
  return at;
}

function grow(needed: number): void {
  const next = new Int32Array(Math.max(needed, draft.length * 2));
  next.set(draft.subarray(0, end));
  draft = next;
}

/** Whether `value` is an integer from `0` to `max`. */
function inRange(value: number, max: number): boolean {
  return value >>> 0 === value && value <= max;
}

export class ASTWriter {
  readonly region: ASTRegion;
  /**
   * The fragments this writer wrote, in order, for a writer that
   * {@link recording} created; `null` for a writer whose region's owner
   * frees fragments by the chunk.
   */
  #written: ASTFragment[] | null = null;

  constructor(region: ASTRegion) {
    this.region = region;
  }

  /**
   * A writer into `region` that lists each fragment it writes
   * ({@link written}), for a writer into a kept region whose owner drops the
   * fragments one by one (`ASTRegion.drop`).
   */
  static recording(region: ASTRegion): ASTWriter {
    const writer = new ASTWriter(region);
    writer.#written = [];
    return writer;
  }

  /**
   * The fragments this writer wrote, in the order it wrote them.
   * @throws {TypeError} for a writer that {@link recording} did not create.
   */
  get written(): readonly ASTFragment[] {
    if (this.#written === null) {
      throw new TypeError('The writer does not list the fragments it writes.');
    }
    return this.#written;
  }

  /**
   * Writes one fragment into the region: `build` writes the fragment's items
   * with this writer and returns the value word of its root.
   */
  fragment<I>(build: (writer: ASTWriter, input: I) => number, input: I): ASTFragment {
    enclosing.push(start, textStart, flags);
    start = end;
    textStart = texts.length;
    flags = 0;
    try {
      return this.#finish(build(this, input));
    } finally {
      end = start;
      texts.length = textStart;
      flags = enclosing.pop()!;
      textStart = enclosing.pop()!;
      start = enclosing.pop()!;
      if (stringIDs.length > RETAINED_STRING_IDS) {
        stringIDs.length = RETAINED_STRING_IDS;
      }
      if (enclosing.length === 0) {
        if (draft.length > RETAINED_DRAFT_WORDS) {
          draft = new Int32Array(INITIAL_DRAFT_WORDS);
        }
        if (hashed.length > RETAINED_HASHED_WORDS) {
          hashed = new Int32Array(INITIAL_HASHED_WORDS);
          hashedBytes = new Uint8Array(hashed.buffer);
        }
      }
    }
  }

  /** Sets `bits` in the flags of the fragment being written. */
  flag(bits: number): void {
    flags |= bits;
  }

  /** The value word of the string `text`. */
  string(text: string): number {
    texts.push(text);
    return astWord(AST_STRING, texts.length - 1 - textStart);
  }

  /** The value word of `value`. */
  boolean(value: boolean): number {
    return value ? AST_TRUE : AST_FALSE;
  }

  /** The value word of the unsigned integer `value`. */
  integer(value: number): number {
    if (!inRange(value, AST_MAX_PAYLOAD)) {
      throw new ASTCapacityError(`A value word cannot hold the integer ${value}.`);
    }
    return astWord(AST_INTEGER, value);
  }

  /** The value word of the hole of slot `slot`. */
  hole(slot: number): number {
    if (!inRange(slot, AST_MAX_PAYLOAD)) {
      throw new ASTCapacityError(`A hole cannot name the slot ${slot}.`);
    }
    flags |= AST_FLAG_HOLE;
    return astWord(AST_HOLE, slot);
  }

  /**
   * Reserves a record of `tag` that holds the fields whose bits `mask` sets,
   * and returns its value word. {@link put} writes each field.
   */
  record(tag: number, mask: number): number {
    if (!inRange(tag, AST_MAX_TAG) || tag === AST_LIST || tag === AST_REFERENCE) {
      throw new ASTCapacityError(`A record cannot have the tag ${tag}.`);
    }
    if (!inRange(mask, (1 << AST_MAX_FIELDS) - 1)) {
      throw new ASTCapacityError(`A record holds at most ${AST_MAX_FIELDS} fields.`);
    }
    const at = take(1 + astBitCount(mask));
    draft[at] = (mask << AST_TAG_BITS) | tag;
    return astWord(AST_RECORD, at - start);
  }

  /** Writes the value word `word` into field `field` of `record`, which holds the field. */
  put(record: number, field: number, word: number): void {
    const at = start + astPayload(record);
    const mask = astHeaderPayload(draft[at]!);
    const bit = 1 << field;
    if (!inRange(field, AST_MAX_FIELDS - 1) || (mask & bit) === 0) {
      throw new ASTCapacityError(`The record holds no field ${field}.`);
    }
    draft[at + 1 + astBitCount(mask & (bit - 1))] = word;
  }

  /** Reserves a list of `length` elements and returns its value word. {@link element} writes each element. */
  list(length: number): number {
    if (!inRange(length, (1 << AST_MAX_FIELDS) - 1)) {
      throw new ASTCapacityError(
        `A list holds at most ${2 ** AST_MAX_FIELDS - 1} elements, not ${length}.`,
      );
    }
    const at = take(1 + length);
    draft[at] = (length << AST_TAG_BITS) | AST_LIST;
    return astWord(AST_LIST_KIND, at - start);
  }

  /** Writes the value word `word` into element `index` of `list`. */
  element(list: number, index: number, word: number): void {
    const at = start + astPayload(list);
    if (!inRange(index, astHeaderPayload(draft[at]!) - 1)) {
      throw new ASTCapacityError(`The list holds no element ${index}.`);
    }
    draft[at + 1 + index] = word;
  }

  /**
   * The value word of a parameter record for position `position` of the
   * statement's parameter list. `type` is the declared type text of the
   * dialect, or `null` when the value's own type is used. `float` says that
   * the value is a number whose literal text had a fraction or an exponent.
   */
  parameter(position: number, type: string | null, float: boolean): number {
    return this.#parameter(position, type, float, false);
  }

  /**
   * The value word of a parameter record whose value prints as a literal:
   * a rendering writes the value at `position` into the text and gives it
   * no placeholder, and the text of a plan's statement gives it the
   * placeholder of its position (`QueryRenderer.print`). `type` is the
   * declared type text of the dialect, which says how the value prints. The record holds no field that depends on the
   * value, so values of one slot type give one structural hash; a reader
   * types the literal from the value.
   */
  literalParameter(position: number, type: string): number {
    return this.#parameter(position, type, false, true);
  }

  #parameter(position: number, type: string | null, float: boolean, literal: boolean): number {
    flags |= AST_FLAG_PARAMETER;
    const record = this.record(
      AST_PARAMETER,
      (1 << AST_PARAMETER_FIELDS.position) |
        (type === null ? 0 : 1 << AST_PARAMETER_FIELDS.type) |
        (float ? 1 << AST_PARAMETER_FIELDS.float : 0) |
        (literal ? 1 << AST_PARAMETER_FIELDS.literal : 0),
    );
    this.put(record, AST_PARAMETER_FIELDS.position, this.integer(position));
    if (type !== null) {
      this.put(record, AST_PARAMETER_FIELDS.type, this.string(type));
    }
    if (float) {
      this.put(record, AST_PARAMETER_FIELDS.float, AST_TRUE);
    }
    if (literal) {
      this.put(record, AST_PARAMETER_FIELDS.literal, AST_TRUE);
    }
    return record;
  }

  /**
   * The value word of a reference record for `fragment`, a fragment of any
   * region. The fragment being written takes the flags of `fragment`. Throws
   * `ASTStaleFragmentError` when the region of `fragment` freed its chunk,
   * and `ASTDetachedRegionError` for a fragment of a detached region.
   */
  reference(fragment: ASTFragment): number {
    const record = this.#reference(fragment);
    flags |= fragment.flags;
    return record;
  }

  /**
   * The value word of a composition record: the prepared body `body` read
   * with `arguments_`, a list with one word for each slot of the body's
   * template, in which the word `0` is an absent argument. The fragment
   * being written takes the flags of `body` without its hole flag.
   */
  composition(body: ASTFragment, arguments_: number): number {
    const record = this.#composition(body, AST_COMPOSITION_FIELDS.arguments, arguments_);
    flags |= body.flags & ~AST_FLAG_HOLE;
    return record;
  }

  /**
   * The value word of a composition record that binds named parameters of
   * `body`: `names` is a list of pairs, the string of a name and what the
   * name reads as in this use: the integer of its position in the
   * statement's parameter list, or the string of its name beside the
   * statement. The fragment being written takes the flags of `body`, and
   * the parameter flag when `names` lists a name.
   */
  binding(body: ASTFragment, names: number): number {
    const record = this.#composition(body, AST_COMPOSITION_FIELDS.names, names);
    flags |= body.flags;
    if (astHeaderPayload(draft[start + astPayload(names)]!) !== 0) {
      flags |= AST_FLAG_PARAMETER;
    }
    return record;
  }

  /**
   * Copies the items of `fragment`, a fragment of any region, into the
   * fragment being written and returns the value word of its root there.
   * Records, lists and reference records are copied as they are and strings
   * by their content, so the copy has the structural hash of `fragment`.
   * The fragment being written takes the flags of `fragment`. Throws
   * `ASTStaleFragmentError` when the region of `fragment` freed its chunk.
   */
  copy(fragment: ASTFragment): number {
    fragment.check();
    const { region } = fragment;
    const chunk = region.chunkAt(fragment.offset);
    const words = chunk.words;
    const local = fragment.offset - chunk.base;
    const count = words[local + AST_FRAGMENT_LENGTH]! - AST_FRAGMENT_HEADER_WORDS;
    const from = local + AST_FRAGMENT_HEADER_WORDS;
    const to = take(count);
    // A record or list word of `fragment` holds a region offset; a word of the draft holds an offset from the draft's start.
    const shift = to - start - (fragment.offset + AST_FRAGMENT_HEADER_WORDS);
    for (let at = 0; at < count;) {
      const header = words[from + at]!;
      draft[to + at++] = header;
      const tag = astTag(header);
      if (tag === AST_REFERENCE) {
        for (let left = AST_REFERENCE_WORDS - 1; left > 0; left--, at++) {
          draft[to + at] = words[from + at]!;
        }
        continue;
      }
      const payload = astHeaderPayload(header);
      for (let left = tag === AST_LIST ? payload : astBitCount(payload); left > 0; left--, at++) {
        draft[to + at] = this.#copied(region, words[from + at]!, shift);
      }
    }
    flags |= words[local + AST_FRAGMENT_FLAGS]!;
    return this.#copied(region, words[local + AST_FRAGMENT_ROOT]!, shift);
  }

  /**
   * Copies fragments from one region into this writer's region in the given
   * order. References to earlier fragments in the list point to their copies;
   * references to other regions stay unchanged. Throws `TypeError` if a
   * fragment references a later fragment in the source region. Copies retain
   * the source fragment's hash, flags, read tables, and placeholders. Throws
   * `ASTStaleFragmentError` if the source region freed a fragment's chunk.
   */
  copyFragments(fragments: readonly ASTFragment[]): ASTFragment[] {
    const copies: ASTFragment[] = [];
    if (fragments.length === 0) {
      return copies;
    }
    const source = fragments[0]!.region;
    // The copy of each source fragment by its region offset, for this call only.
    const copied = new Map<number, ASTFragment>();
    for (const fragment of fragments) {
      if (fragment.region !== source) {
        throw new TypeError('The fragments to copy belong to more than one region.');
      }
      const copy = this.fragment((writer) => writer.#copyRemapped(fragment, source, copied), null);
      copy.readTables = fragment.readTables;
      copy.placeholders = fragment.placeholders;
      copied.set(fragment.offset, copy);
      copies.push(copy);
    }
    return copies;
  }

  /**
   * Copies `root` and the listed fragments it reaches through reference
   * records into this writer's region. The list must contain fragments from
   * `root`'s region in write order, including `root`. Unreachable fragments
   * are omitted. Returns the copied root and all copied fragments.
   */
  copyReachable(
    root: ASTFragment,
    fragments: readonly ASTFragment[],
  ): { root: ASTFragment; copies: ASTFragment[] } {
    const { region } = root;
    // The region offsets that the copies need, found from the root; for this call only.
    const needed = new Set<number>([root.offset]);
    const queue = [root];
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      for (const offset of referencedOffsets(next, region.id)) {
        if (!needed.has(offset)) {
          needed.add(offset);
          const target = fragments.find((fragment) => fragment.offset === offset);
          if (target === undefined) {
            throw new TypeError(
              'A fragment to copy references a fragment of its region that the list does not hold.',
            );
          }
          queue.push(target);
        }
      }
    }
    const copies = this.copyFragments(fragments.filter((fragment) => needed.has(fragment.offset)));
    return { root: copies.at(-1)!, copies };
  }

  /**
   * Copies `fragment`, rewriting references to copied fragments to point to
   * their copies; see {@link copyFragments}.
   */
  #copyRemapped(
    fragment: ASTFragment,
    source: ASTRegion,
    copied: ReadonlyMap<number, ASTFragment>,
  ): number {
    const root = this.copy(fragment);
    for (let at = start; at < end;) {
      const header = draft[at]!;
      const tag = astTag(header);
      if (tag !== AST_REFERENCE) {
        const payload = astHeaderPayload(header);
        at += 1 + (tag === AST_LIST ? payload : astBitCount(payload));
        continue;
      }
      if (astPayload(draft[at + 1]!) === source.id) {
        const target = copied.get(astPayload(draft[at + 2]!));
        if (target === undefined) {
          throw new TypeError(
            'A fragment to copy references a fragment of its region that no earlier copy holds.',
          );
        }
        draft[at + 1] = this.integer(target.region.id);
        draft[at + 2] = this.integer(target.offset);
        draft[at + AST_REFERENCE_GENERATION] = target.generation;
      }
      at += AST_REFERENCE_WORDS;
    }
    return root;
  }

  /** The value word `word` of a fragment of `region` as the draft holds it; see {@link copy}. */
  #copied(region: ASTRegion, word: number, shift: number): number {
    switch (astKind(word)) {
      case AST_RECORD:
      case AST_LIST_KIND:
        return astWord(astKind(word), astPayload(word) + shift);
      case AST_STRING:
        return this.string(region.text(astPayload(word)));
      default:
        return word;
    }
  }

  #composition(body: ASTFragment, field: number, list: number): number {
    const reference = this.#reference(body);
    const record = this.record(AST_COMPOSITION, (1 << AST_COMPOSITION_FIELDS.body) | (1 << field));
    this.put(record, AST_COMPOSITION_FIELDS.body, reference);
    this.put(record, field, list);
    return record;
  }

  /**
   * The value word of a mark record: `value` with the index `index`, an
   * integer word or the hole that reads one.
   */
  mark(index: number, value: number): number {
    const record = this.record(
      AST_MARK,
      (1 << AST_MARK_FIELDS.index) | (1 << AST_MARK_FIELDS.value),
    );
    this.put(record, AST_MARK_FIELDS.index, index);
    this.put(record, AST_MARK_FIELDS.value, value);
    return record;
  }

  #reference(fragment: ASTFragment): number {
    fragment.check();
    if (fragment.region.detached) {
      throw new ASTDetachedRegionError('referenced');
    }
    const at = take(AST_REFERENCE_WORDS);
    draft[at] =
      (((1 << AST_REFERENCE_FIELDS.region) | (1 << AST_REFERENCE_FIELDS.offset)) << AST_TAG_BITS) |
      AST_REFERENCE;
    draft[at + 1] = this.integer(fragment.region.id);
    draft[at + 2] = this.integer(fragment.offset);
    draft[at + AST_REFERENCE_GENERATION] = fragment.generation;
    const chunk = fragment.region.chunkAt(fragment.offset);
    const from = fragment.offset - chunk.base + AST_FRAGMENT_HASH;
    for (let word = 0; word < 4; word++) {
      draft[at + AST_REFERENCE_HASH + word] = chunk.words[from + word]!;
    }
    return astWord(AST_RECORD, at - start);
  }

  /** Copies the innermost draft, whose root is `root`, into the region. */
  #finish(root: number): ASTFragment {
    const count = end - start;
    const textCount = texts.length - textStart;
    let needed = AST_FRAGMENT_HEADER_WORDS + count;
    for (let index = textStart; index < texts.length; index++) {
      needed += stringWords(texts[index]!.length);
    }
    const chunk = this.region.chunkFor(needed);
    for (let index = 0; index < textCount; index++) {
      stringIDs[index] = chunk.intern(texts[textStart + index]!);
    }
    const offset = chunk.allocate(AST_FRAGMENT_HEADER_WORDS + count);
    // A record or list word of the draft holds an offset from the draft's start.
    const relocation = (offset + AST_FRAGMENT_HEADER_WORDS) << AST_KIND_BITS;
    const words = chunk.words;
    const local = offset - chunk.base;
    let out = local + AST_FRAGMENT_HEADER_WORDS;
    for (let at = start; at < end;) {
      const header = draft[at++]!;
      words[out++] = header;
      const tag = astTag(header);
      if (tag === AST_REFERENCE) {
        // Two integer fields, the generation and the four hash words, none of which is relocated.
        for (let left = AST_REFERENCE_WORDS - 1; left > 0; left--) {
          words[out++] = draft[at++]!;
        }
        continue;
      }
      const payload = astHeaderPayload(header);
      for (let left = tag === AST_LIST ? payload : astBitCount(payload); left > 0; left--) {
        words[out++] = placed(draft[at++]!, relocation);
      }
    }
    words[local + AST_FRAGMENT_LENGTH] = AST_FRAGMENT_HEADER_WORDS + count;
    words[local + AST_FRAGMENT_FLAGS] = flags;
    words[local + AST_FRAGMENT_ROOT] = placed(root, relocation);
    hashRoot(root);
    words[local + AST_FRAGMENT_HASH] = hash[0]!;
    words[local + AST_FRAGMENT_HASH + 1] = hash[1]!;
    words[local + AST_FRAGMENT_HASH + 2] = hash[2]!;
    words[local + AST_FRAGMENT_HASH + 3] = hash[3]!;
    const fragment = new ASTFragment(this.region, offset);
    this.#written?.push(fragment);
    return fragment;
  }
}

/** The draft value word `word` as the region holds it. */
function placed(word: number, relocation: number): number {
  switch (astKind(word)) {
    case AST_RECORD:
    case AST_LIST_KIND:
      return word + relocation;
    case AST_STRING:
      return astWord(AST_STRING, stringIDs[astPayload(word)]!);
    default:
      return word;
  }
}

/** Leaves the structural hash of the draft's root word `root` in {@link hash}. */
function hashRoot(root: number): void {
  const kind = astKind(root);
  if (kind === AST_RECORD || kind === AST_LIST_KIND) {
    hashItem(start + astPayload(root));
    return;
  }
  // A root that is no item hashes as a list of one element does.
  let at = 0;
  hashed[at++] = 1 << AST_TAG_BITS;
  at = hashValue(root, at);
  hashBytes128Into(hashedBytes, 0, at * 4, hash);
}

/**
 * Leaves the structural hash of the draft item at `at` in {@link hash}: the
 * hash of the item's first word and of its values, where a record, a list
 * and a reference contribute their own hash. A reference record has the
 * hash of the fragment it names.
 */
function hashItem(at: number): void {
  const header = draft[at]!;
  const tag = astTag(header);
  if (tag === AST_REFERENCE) {
    hash[0] = draft[at + AST_REFERENCE_HASH]!;
    hash[1] = draft[at + AST_REFERENCE_HASH + 1]!;
    hash[2] = draft[at + AST_REFERENCE_HASH + 2]!;
    hash[3] = draft[at + AST_REFERENCE_HASH + 3]!;
    return;
  }
  const payload = astHeaderPayload(header);
  const count = tag === AST_LIST ? payload : astBitCount(payload);
  const children = childHashes.length;
  let size = 1 + count;
  for (let index = 1; index <= count; index++) {
    const word = draft[at + index]!;
    const kind = astKind(word);
    if (kind === AST_RECORD || kind === AST_LIST_KIND) {
      hashItem(start + astPayload(word));
      childHashes.push(hash[0]!, hash[1]!, hash[2]!, hash[3]!);
      size += 4;
    } else if (kind === AST_STRING) {
      size += (texts[textStart + astPayload(word)]!.length + 1) >> 1;
    }
  }
  if (size > hashed.length) {
    hashed = new Int32Array(Math.max(size, hashed.length * 2));
    hashedBytes = new Uint8Array(hashed.buffer);
  }
  let out = 0;
  let child = children;
  hashed[out++] = header;
  for (let index = 1; index <= count; index++) {
    const word = draft[at + index]!;
    const kind = astKind(word);
    if (kind === AST_RECORD || kind === AST_LIST_KIND) {
      // One marker for a record, a list and a reference, which hash by what they hold.
      hashed[out++] = AST_RECORD;
      hashed[out++] = childHashes[child++]!;
      hashed[out++] = childHashes[child++]!;
      hashed[out++] = childHashes[child++]!;
      hashed[out++] = childHashes[child++]!;
    } else {
      out = hashValue(word, out);
    }
  }
  childHashes.length = children;
  hashBytes128Into(hashedBytes, 0, out * 4, hash);
}

/**
 * Writes what the hash covers of the draft value `word`, which is no item,
 * into {@link hashed} from `out`, and returns the end: a string as its
 * length and UTF-16 code units, and any other value as its word.
 */
function hashValue(word: number, out: number): number {
  if (astKind(word) !== AST_STRING) {
    hashed[out++] = word;
    return out;
  }
  const text = texts[textStart + astPayload(word)]!;
  hashed[out++] = astWord(AST_STRING, text.length);
  for (let unit = 0; unit < text.length; unit += 2) {
    // `charCodeAt` past the end is `NaN`, which the shift reads as 0.
    hashed[out++] = text.charCodeAt(unit) | (text.charCodeAt(unit + 1) << 16);
  }
  return out;
}

/**
 * The region offsets of the fragments of the region `region` that the
 * reference records of `fragment` name, in the order of the records.
 */
function referencedOffsets(fragment: ASTFragment, region: number): number[] {
  fragment.check();
  const chunk = fragment.region.chunkAt(fragment.offset);
  const words = chunk.words;
  const local = fragment.offset - chunk.base;
  const last = local + words[local + AST_FRAGMENT_LENGTH]!;
  const offsets: number[] = [];
  for (let at = local + AST_FRAGMENT_HEADER_WORDS; at < last;) {
    const header = words[at]!;
    const tag = astTag(header);
    if (tag === AST_REFERENCE) {
      if (astPayload(words[at + 1]!) === region) {
        offsets.push(astPayload(words[at + 2]!));
      }
      at += AST_REFERENCE_WORDS;
      continue;
    }
    const payload = astHeaderPayload(header);
    at += 1 + (tag === AST_LIST ? payload : astBitCount(payload));
  }
  return offsets;
}

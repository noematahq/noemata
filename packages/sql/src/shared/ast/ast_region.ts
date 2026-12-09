import { canShareMemory } from '@noemata/std/shared_memory.ts';
import {
  ASTAdoptedRegionError,
  ASTCapacityError,
  ASTDetachedRegionError,
  ASTKeptRegionResetError,
  ASTRegionDisposedError,
  UnknownASTChunkError,
} from './ast_errors.ts';
import type { ASTFragment } from './ast_fragment.ts';
import { AST_CHUNK_SHIFT, AST_CHUNK_SPAN, AST_MAX_PAYLOAD } from './ast_words.ts';

/**
 * Regions: the buffers that hold AST fragments.
 *
 * A region is a list of chunks with one owner. A chunk is one buffer of
 * `Int32` words:
 *
 * - word 0: the chunk's generation, which changes when the region frees the chunk;
 * - word 1: the words in use from the start of the chunk;
 * - word 2: the number of strings;
 * - from word 3: string bodies and fragments, in the order they were written;
 * - from the end downward: the string directory, one word for each string
 *   with the chunk offset of its body.
 *
 * A string body is its length in UTF-16 code units followed by the units,
 * two in each word. A fragment and the strings it names are in one chunk, so
 * a chunk whose fragments are all dropped can be freed on its own.
 *
 * @module
 */

const GENERATION = 0;
const USED = 1;
const STRINGS = 2;
const CHUNK_HEADER_WORDS = 3;

/**
 * The bytes of buffers that a region keeps at a {@link ASTRegion.reset}:
 * 256 KiB, the size of the largest chunk a region adds for a fragment that
 * fits one chunk. A statement that needs more allocates the rest again.
 */
export const AST_RESET_KEPT_BYTES = AST_CHUNK_SPAN * 4;

/**
 * The header of a chunk: the word that holds each value, and the number of
 * header words, which a chunk without a string or a fragment has in use.
 */
export const AST_CHUNK_HEADER = {
  generation: GENERATION,
  used: USED,
  strings: STRINGS,
  words: CHUNK_HEADER_WORDS,
} as const;

/** The words of a region's first chunk. Each later chunk doubles up to {@link AST_CHUNK_SPAN}. */
const FIRST_CHUNK_WORDS = 1 << 10;

/** The most UTF-16 code units that one `String.fromCharCode` call decodes; a longer call overflows the stack. */
const DECODE_UNITS = 1 << 13;

let nextRegionID = 1;

/** Receives the first index and index count of a chunk freed by an AST region. */
export type ASTChunkFreeListener = (chunk: number, indexes: number) => void;

/** One buffer of a region. */
export class ASTChunk {
  /** The chunk's index in its region. A chunk larger than {@link AST_CHUNK_SPAN} also takes the indexes after it. */
  readonly index: number;
  /** The region offset of the chunk's word 0. */
  readonly base: number;
  readonly buffer: ArrayBufferLike;
  readonly words: Int32Array;
  readonly #units: Uint16Array;
  /**
   * A cache of the chunk's strings by string index: the string that the
   * writer interned, or the decoded body in a region that was adopted. It
   * holds at most the chunk's strings and is emptied when the generation
   * of the chunk changes.
   */
  #texts: (string | undefined)[] = [];
  /** The generation that {@link #texts} was filled under. */
  #textsGeneration: number;
  /**
   * The string index of each string of the chunk, by text, while the region
   * writes into the chunk; `null` once the region writes into another chunk.
   */
  #indexes: Map<string, number> | null = null;
  /** The fragments placed in the chunk since it was last freed that no owner has dropped. */
  #live = 0;

  /** `owned` is `false` for a chunk of an adopted region, whose words only {@link receive} writes. */
  constructor(index: number, buffer: ArrayBufferLike, owned: boolean) {
    this.index = index;
    this.base = index << AST_CHUNK_SHIFT;
    this.buffer = buffer;
    this.words = new Int32Array(buffer);
    this.#units = new Uint16Array(buffer);
    if (owned && this.words[USED] === 0) {
      this.words[USED] = CHUNK_HEADER_WORDS;
    }
    this.#textsGeneration = this.words[GENERATION]!;
  }

  get generation(): number {
    return Atomics.load(this.words, GENERATION);
  }

  /** The words in use from the start of the chunk. */
  get used(): number {
    return this.words[USED]!;
  }

  /** The number of strings the chunk stores. */
  get strings(): number {
    return this.words[STRINGS]!;
  }

  /**
   * A copy of the words that a holder of a copy lacks when its copy has
   * `used` words in use and `strings` strings of the chunk's generation:
   * the words written from `used`, then the directory words of the strings
   * from index `strings`. {@link receive} writes it into the holder's copy.
   */
  since(used: number, strings: number): Int32Array<ArrayBuffer> {
    const words = this.words;
    const end = words[USED]!;
    const directory = words.length - words[STRINGS]!;
    const copy = new Int32Array(end - used + (words[STRINGS]! - strings));
    copy.set(words.subarray(used, end));
    copy.set(words.subarray(directory, words.length - strings), end - used);
    return copy;
  }

  /**
   * Brings a copy of a chunk to the owner's state: `words` is the owner's
   * {@link since} for the copy's `used` and `strings`, and `generation` and
   * `toStrings` are the owner's generation and number of strings.
   */
  receive(
    generation: number,
    used: number,
    strings: number,
    toStrings: number,
    words: Int32Array,
  ): void {
    const body = words.length - (toStrings - strings);
    const own = this.words;
    own.set(words.subarray(0, body), used);
    own.set(words.subarray(body), own.length - toStrings);
    own[GENERATION] = generation;
    own[USED] = used + body;
    own[STRINGS] = toStrings;
  }

  /** The words that a fragment and its new strings can still take. */
  get room(): number {
    return this.words.length - this.words[USED]! - this.words[STRINGS]!;
  }

  /** The fragments of the chunk that no owner has dropped. */
  get live(): number {
    return this.#live;
  }

  /**
   * Takes the `count` words of one fragment, counts the fragment as live and
   * returns the region offset of its first word. The caller checked {@link room}.
   */
  allocate(count: number): number {
    const local = this.words[USED]!;
    this.words[USED] = local + count;
    this.#live++;
    return this.base + local;
  }

  /** Counts one fragment of the chunk as dropped and returns whether the chunk holds no live fragment. */
  drop(): boolean {
    return --this.#live === 0;
  }

  /**
   * The string ID of `text` in this chunk, which stores the text when it
   * does not hold it. The caller checked {@link room}.
   *
   * The order of the writes lets a holder of a shared chunk read while the
   * owner writes: the body is complete before the directory word names it,
   * and the directory word is written before the string count includes it.
   * {@link free} clears the directory before it changes the generation. A
   * directory word that is not `0` under an unchanged generation therefore
   * names a complete body that does not change.
   */
  intern(text: string): number {
    const indexes = (this.#indexes ??= new Map());
    let index = indexes.get(text);
    if (index === undefined) {
      const words = this.words;
      const local = words[USED]!;
      words[USED] = local + stringBodyWords(text.length);
      words[local] = text.length;
      const units = this.#units;
      const first = (local + 1) * 2;
      for (let at = 0; at < text.length; at++) {
        units[first + at] = text.charCodeAt(at);
      }
      index = words[STRINGS]!;
      Atomics.store(words, words.length - 1 - index, local);
      words[STRINGS] = index + 1;
      this.#texts[index] = text;
      indexes.set(text, index);
    }
    return this.base + index;
  }

  /**
   * The string with the region string ID `id`. A holder of a shared chunk
   * can decode while the owner frees the chunk and writes into it again. The
   * decoded string is cached only when the generation is the same before
   * and after the decode, the directory word of the string was written
   * under that generation and is unchanged, and the string count includes
   * the index; see {@link intern} for why that is sufficient.
   */
  text(id: number): string {
    const words = this.words;
    const generation = Atomics.load(words, GENERATION);
    if (generation !== this.#textsGeneration) {
      this.#texts = [];
      this.#textsGeneration = generation;
    }
    const index = id - this.base;
    const cached = this.#texts[index];
    if (cached !== undefined) {
      return cached;
    }
    const entry = words.length - 1 - index;
    const local = Atomics.load(words, entry);
    const text = this.#decode(local);
    if (
      local !== 0 &&
      Atomics.load(words, entry) === local &&
      Atomics.load(words, GENERATION) === generation &&
      index < words[STRINGS]!
    ) {
      this.#texts[index] = text;
    }
    return text;
  }

  /** The string whose body starts at the chunk offset `local`; `0` is the directory word of no string. */
  #decode(local: number): string {
    if (local <= 0) {
      return '';
    }
    const first = (local + 1) * 2;
    // A chunk that its owner reuses during the read can hold any length here.
    const end = Math.min(first + this.words[local]!, this.#units.length);
    let text = '';
    for (let at = first; at < end; at += DECODE_UNITS) {
      text += String.fromCharCode.apply(
        null,
        this.#units.subarray(at, Math.min(end, at + DECODE_UNITS)) as unknown as number[],
      );
    }
    return text;
  }

  /** Ends writing into the chunk until the region frees it. */
  seal(): void {
    this.#indexes = null;
  }

  /**
   * Clears the string directory, changes the generation and empties the
   * chunk, in that order; see {@link intern}.
   */
  free(): void {
    const words = this.words;
    words.fill(0, words.length - words[STRINGS]!);
    this.#textsGeneration = Atomics.add(words, GENERATION, 1) + 1;
    this.#texts = [];
    this.words[USED] = CHUNK_HEADER_WORDS;
    this.words[STRINGS] = 0;
    this.#indexes = null;
    this.#live = 0;
  }
}

/** The words of the body of a string of `length` UTF-16 code units. */
function stringBodyWords(length: number): number {
  return 1 + ((length + 1) >> 1);
}

/** The most words that interning a string of `length` code units takes: its body and its directory word. */
export function stringWords(length: number): number {
  return 1 + stringBodyWords(length);
}

/**
 * Returns the chunk-buffer bytes of regions this realm created with
 * {@link ASTRegion.create}. `kept` selects regions retained for stores and
 * the process; `false` selects run and render regions. Adopted views and
 * detached regions are excluded. Reset removes bytes for trimmed chunks,
 * disposal removes the remaining bytes, and garbage collection removes bytes
 * from regions dropped without disposal.
 */
const createdBytes = { kept: 0, run: 0 };

/** The bytes that one created region has in {@link createdBytes}. */
interface CountedRegionBytes {
  readonly kept: boolean;
  bytes: number;
}

/**
 * Removes the bytes of a region that was garbage collected without disposal
 * from {@link createdBytes}. The collector frees the buffers of such a
 * region, so the count follows the collector.
 */
const collectedRegions = new FinalizationRegistry<CountedRegionBytes>((counted) => {
  createdBytes[counted.kept ? 'kept' : 'run'] -= counted.bytes;
});

/** Returns chunk-buffer bytes of this realm's created regions; `kept` selects retained or run and render regions. */
export function astRegionBytes(kept: boolean): number {
  return kept ? createdBytes.kept : createdBytes.run;
}

/**
 * A buffer that holds AST fragments. Its owner frees it with
 * `Symbol.dispose`. The buffers are `SharedArrayBuffer`s in a shared region,
 * which a worker reads in place, and `ArrayBuffer`s in a plain region, which
 * a worker holds copies of.
 *
 * A region grows by adding chunks and does not move a word that it wrote.
 * It frees whole chunks: {@link free} changes the generation of a chunk and
 * the region writes later fragments into the freed chunk. A read of a
 * disposed region throws `ASTRegionDisposedError`.
 */
export class ASTRegion implements Disposable {
  /**
   * A region for this realm: shared when the realm can share memory with its
   * workers. A region takes one of the realm's 2^29 - 1 region IDs for good,
   * so the owner of the fragments of a run or a render keeps one region and
   * calls {@link reset} between runs in place of creating a region for each.
   */
  static create(kept: boolean): ASTRegion {
    if (nextRegionID > AST_MAX_PAYLOAD) {
      throw new ASTCapacityError(
        'The realm created more AST regions than a reference record can name.',
      );
    }
    return new ASTRegion(nextRegionID++, canShareMemory(), kept, false, false);
  }

  /**
   * A kept region of one fragment that takes no region ID: its ID is `0`,
   * no `StatementAST` lists it, and a reference record cannot name its
   * fragment, so a composer copies the fragment into the region of a
   * statement. Its one chunk is sized to the first fragment a writer
   * finishes in it. The holder of the fragment holds the region, which is
   * collected with the holder.
   */
  static detached(): ASTRegion {
    return new ASTRegion(0, false, true, false, true);
  }

  /**
   * A holder's view of region `id` that has no chunk yet. The holder adds
   * each chunk with {@link adoptChunk}: the owner's buffer of a shared
   * region, and a buffer that the holder fills with `ASTChunk.receive` for
   * a plain region. The view reads fragments, and it can be neither written
   * nor freed.
   */
  static adoptEmpty(id: number, shared: boolean, kept: boolean): ASTRegion {
    return new ASTRegion(id, shared, kept, true, false);
  }

  /**
   * The region's ID, which a reference record holds. An ID is unique among
   * the regions that one realm created. A realm that adopts regions keeps
   * the regions of each realm it adopts from apart from its own, and a
   * reader takes regions with distinct IDs.
   */
  readonly id: number;
  readonly shared: boolean;
  /**
   * Whether the region's fragments outlive the statement that reads them:
   * `true` for the region of a store or of the process, `false` for the
   * region of a run or a render.
   */
  readonly kept: boolean;
  readonly #adopted: boolean;
  /** Whether the region is {@link detached}. */
  readonly #detached: boolean;
  /** The chunk of each chunk index; a chunk larger than {@link AST_CHUNK_SPAN} is at each index it takes. */
  #chunks: ASTChunk[] = [];
  /** The most chunk indexes the region has held; {@link trim} lowers the number it holds. */
  #indexesEver = 0;
  /**
   * The generation that a new chunk starts with: above every generation
   * that a chunk dropped by {@link trim} had while it held fragments, so a
   * handle on a fragment of a dropped chunk never matches the chunk that
   * takes its index later.
   */
  #firstGeneration = 0;
  /** Whether a fragment was written since the region was created or last {@link reset}. */
  #written = false;
  /** The chunk that takes the next fragment. */
  #open: ASTChunk | null = null;
  /** The freed chunks that hold no fragment. */
  readonly #empty: ASTChunk[] = [];
  /** The number of chunks the region has freed. */
  #frees = 0;
  #bytes = 0;
  #lastChunkWords = FIRST_CHUNK_WORDS >> 1;
  #disposed = false;
  /** The listeners of {@link onDispose}, in the order they subscribed. */
  #disposalListeners: (() => void)[] = [];
  /** The listeners of {@link onFree}, in the order they subscribed. */
  #freeListeners: ASTChunkFreeListener[] = [];
  /** The region's bytes in the realm's count; `null` for an adopted view and a detached region, which are not counted. */
  readonly #counted: CountedRegionBytes | null;

  private constructor(
    id: number,
    shared: boolean,
    kept: boolean,
    adopted: boolean,
    detached: boolean,
  ) {
    this.id = id;
    this.shared = shared;
    this.kept = kept;
    this.#adopted = adopted;
    this.#detached = detached;
    this.#counted = adopted || detached ? null : { kept, bytes: 0 };
    if (this.#counted !== null) {
      collectedRegions.register(this, this.#counted, this.#counted);
    }
  }

  /** Whether the region is {@link detached}, so a reference record cannot name its fragment. */
  get detached(): boolean {
    return this.#detached;
  }

  /** Whether the owner disposed the region. Every chunk's generation changed when it did. */
  get disposed(): boolean {
    return this.#disposed;
  }

  /** The bytes of the buffers the region holds. */
  get bytes(): number {
    return this.#bytes;
  }

  /**
   * Whether no fragment was written since the region was created or last
   * {@link reset}. The composer of a statement reads it to know that the
   * region holds nothing but the statement it writes.
   */
  get empty(): boolean {
    return !this.#written;
  }

  /**
   * The number of chunk indexes the region has given out. A chunk larger
   * than {@link AST_CHUNK_SPAN} takes several.
   */
  get indexCount(): number {
    return this.#chunks.length;
  }

  /**
   * The region offset after the last word of the chunk the region writes
   * into, and `0` before the first write. Two states of a region with equal
   * {@link indexCount}, {@link freePoint} and write point hold equal words:
   * without a free, the region writes into one chunk until it adds a chunk.
   */
  get writePoint(): number {
    const open = this.#open;
    return open === null ? 0 : open.base + open.used;
  }

  /**
   * Adds the next chunk of an adopted region, which takes `indexes` chunk
   * indexes from {@link indexCount}. A holder passes the number of indexes
   * of the owner's chunk for a copy that is smaller than the owner's
   * buffer, because the size of the copy does not tell it. The strings of
   * the copy are addressed from the end of `buffer`, so `ASTChunk.receive`
   * places them there. Without `indexes`, the size of `buffer` gives the
   * number, as for a chunk of the owner.
   */
  adoptChunk(buffer: ArrayBufferLike, indexes?: number): ASTChunk {
    if (!this.#adopted) {
      throw new Error(`AST region ${this.id} is not adopted and adds its own chunks.`);
    }
    return this.#add(buffer, indexes);
  }

  /** The chunk that holds the region offset or string ID `offset`. */
  chunkAt(offset: number): ASTChunk {
    return this.#chunks[offset >>> AST_CHUNK_SHIFT] ?? this.#missing(offset >>> AST_CHUNK_SHIFT);
  }

  /** The word at the region offset `offset`. */
  word(offset: number): number {
    const chunk =
      this.#chunks[offset >>> AST_CHUNK_SHIFT] ?? this.#missing(offset >>> AST_CHUNK_SHIFT);
    return chunk.words[offset - chunk.base]!;
  }

  /** The string with the string ID `id`. */
  text(id: number): string {
    return this.chunkAt(id).text(id);
  }

  /** Throws for the chunk index `chunk`, which the region does not hold. */
  #missing(chunk: number): never {
    throw this.#disposed
      ? new ASTRegionDisposedError(this.id)
      : new UnknownASTChunkError(this.id, chunk);
  }

  /**
   * The generation of the chunk at index `chunk`. In a shared region the
   * generation is a word of the chunk's buffer, so every holder reads the
   * owner's value.
   */
  generation(chunk: number): number {
    const held = this.#chunks[chunk];
    if (held !== undefined) {
      return held.generation;
    }
    // A chunk that `reset` dropped: no handle on one of its fragments holds this generation.
    return chunk < this.#indexesEver && !this.#disposed
      ? this.#firstGeneration
      : this.#missing(chunk);
  }

  /**
   * The number of chunks the region has freed. A reader of a shared region
   * compares the point before and after a read, and a holder of a copy
   * compares it with the point of its last sync.
   */
  get freePoint(): number {
    return this.#frees;
  }

  /** The fragments in the chunk at index `chunk` that no owner has dropped. */
  live(chunk: number): number {
    return (this.#chunks[chunk] ?? this.#missing(chunk)).live;
  }

  /**
   * Counts `fragment`, a fragment of this region that its owner no longer
   * keeps, as dropped. Returns whether its chunk now holds no live fragment.
   * The chunk is not freed: its owner frees it when no reader can hold a
   * fragment of it (see `ASTChunkRelease`).
   */
  drop(fragment: ASTFragment): boolean {
    return this.chunkAt(fragment.offset).drop();
  }

  /**
   * Frees the chunk at index `chunk`, whose fragments the caller has all
   * dropped: its generation changes, and the region writes later fragments
   * into it.
   */
  free(chunk: number): void {
    if (this.#adopted) {
      throw new ASTAdoptedRegionError(this.id, 'freed');
    }
    const freed = this.#chunks[chunk] ?? this.#missing(chunk);
    freed.free();
    this.#frees++;
    if (freed !== this.#open && !this.#empty.includes(freed)) {
      this.#empty.push(freed);
    }
    const listeners = this.#freeListeners;
    if (listeners.length > 0) {
      const indexes = Math.ceil(freed.words.length / AST_CHUNK_SPAN);
      for (const listener of listeners) {
        listener(freed.index, indexes);
      }
    }
  }

  /**
   * Frees every chunk of a region that is not kept: the generation of every
   * chunk changes, so every fragment of the region is stale. The region
   * keeps the first chunks whose buffers take at most
   * {@link AST_RESET_KEPT_BYTES} together and writes later fragments into
   * them; it drops the chunks beyond, so the buffers of one large statement
   * are given back. The owner of the region of a run or a render calls this
   * between runs.
   *
   * Each chunk counts as one free in {@link freePoint}, a dropped chunk as
   * one more, and {@link indexCount} falls by the dropped indexes. A chunk
   * that takes a dropped index later starts with a generation that no
   * handle on a fragment of the dropped chunk holds.
   */
  reset(): void {
    if (this.#disposed) {
      throw new ASTRegionDisposedError(this.id);
    }
    if (this.#adopted) {
      throw new ASTAdoptedRegionError(this.id, 'freed');
    }
    if (this.kept) {
      throw new ASTKeptRegionResetError(this.id);
    }
    this.#empty.length = 0;
    this.#open = null;
    this.#written = false;
    for (let index = 0; index < this.#chunks.length; index++) {
      const chunk = this.#chunks[index]!;
      if (chunk.index !== index) {
        continue;
      }
      chunk.free();
      this.#frees++;
      if (this.#open === null) {
        this.#open = chunk;
      } else {
        this.#empty.push(chunk);
      }
    }
    if (this.#bytes > AST_RESET_KEPT_BYTES) {
      this.#dropBeyond(AST_RESET_KEPT_BYTES);
    }
  }

  /** Drops the freed chunks beyond the first chunks whose buffers take at most `bytes` bytes together. */
  #dropBeyond(bytes: number): void {
    const chunks = this.#chunks;
    let indexes = 0;
    let held = 0;
    let lastWords = FIRST_CHUNK_WORDS >> 1;
    while (indexes < chunks.length) {
      const chunk = chunks[indexes]!;
      const size = chunk.buffer.byteLength;
      if (held + size > bytes) {
        break;
      }
      held += size;
      lastWords = Math.min(AST_CHUNK_SPAN, chunk.words.length);
      indexes += Math.ceil(chunk.words.length / AST_CHUNK_SPAN);
    }
    for (let index = indexes; index < chunks.length; index++) {
      const chunk = chunks[index]!;
      if (chunk.index !== index) {
        continue;
      }
      this.#frees++;
      this.#firstGeneration = Math.max(this.#firstGeneration, chunk.generation);
    }
    chunks.length = indexes;
    this.#count(held - this.#bytes);
    this.#bytes = held;
    this.#lastChunkWords = lastWords;
    if (this.#open !== null && this.#open.index >= indexes) {
      this.#open = null;
    }
    let kept = 0;
    for (const chunk of this.#empty) {
      if (chunk.index < indexes) {
        this.#empty[kept++] = chunk;
      }
    }
    this.#empty.length = kept;
  }

  /**
   * The chunk that takes a fragment of `words` words, its new strings
   * included: the chunk the region writes into when it has the room, and
   * otherwise a freed chunk or a new one.
   */
  chunkFor(words: number): ASTChunk {
    if (this.#disposed) {
      throw new ASTRegionDisposedError(this.id);
    }
    if (this.#adopted) {
      throw new ASTAdoptedRegionError(this.id, 'written');
    }
    if (this.#detached) {
      if (this.#written) {
        throw new ASTDetachedRegionError('written again');
      }
      this.#written = true;
      return (this.#open = this.#add(new ArrayBuffer((words + CHUNK_HEADER_WORDS) * 4)));
    }
    this.#written = true;
    let open = this.#open;
    if (open !== null && open.room >= words) {
      return open;
    }
    open?.seal();
    const empty = this.#empty.findIndex((chunk) => chunk.room >= words);
    if (empty !== -1) {
      open = this.#empty.splice(empty, 1)[0]!;
    } else {
      const needed = words + CHUNK_HEADER_WORDS;
      const size =
        needed > AST_CHUNK_SPAN
          ? Math.ceil(needed / AST_CHUNK_SPAN) * AST_CHUNK_SPAN
          : Math.min(AST_CHUNK_SPAN, Math.max(this.#lastChunkWords * 2, powerOfTwo(needed)));
      if (size <= AST_CHUNK_SPAN) {
        this.#lastChunkWords = size;
      }
      open = this.#add(this.shared ? new SharedArrayBuffer(size * 4) : new ArrayBuffer(size * 4));
    }
    this.#open = open;
    return open;
  }

  #add(
    buffer: ArrayBufferLike,
    indexes = Math.ceil(buffer.byteLength / 4 / AST_CHUNK_SPAN),
  ): ASTChunk {
    const index = this.#chunks.length;
    if ((index + indexes) * AST_CHUNK_SPAN - 1 > AST_MAX_PAYLOAD) {
      throw new ASTCapacityError(`AST region ${this.id} exceeds the offsets a value word holds.`);
    }
    if (!this.#adopted && this.#firstGeneration !== 0) {
      new Int32Array(buffer)[GENERATION] = this.#firstGeneration;
    }
    const chunk = new ASTChunk(index, buffer, !this.#adopted);
    for (let taken = 0; taken < indexes; taken++) {
      this.#chunks.push(chunk);
    }
    this.#indexesEver = Math.max(this.#indexesEver, this.#chunks.length);
    this.#bytes += buffer.byteLength;
    this.#count(buffer.byteLength);
    return chunk;
  }

  /** Adds `bytes` to the realm's count of created regions ({@link createdBytes}) for a region that is in it. */
  #count(bytes: number): void {
    const counted = this.#counted;
    if (counted === null) {
      return;
    }
    counted.bytes += bytes;
    createdBytes[counted.kept ? 'kept' : 'run'] += bytes;
  }

  /**
   * Calls `listener` once when the region is disposed, after its chunks are
   * freed. A holder of values for the region, such as an engine's programs
   * or a sender's record of what its workers hold, drops them in the
   * listener, so the owner of the region tells no one. Disposing the result
   * removes the listener; a holder that ends before the region does so, or
   * the region keeps it reachable.
   *
   * @throws ASTRegionDisposedError when the region is disposed already.
   */
  onDispose(listener: () => void): Disposable {
    if (this.#disposed) {
      throw new ASTRegionDisposedError(this.id);
    }
    this.#disposalListeners.push(listener);
    return {
      [Symbol.dispose]: () => {
        const at = this.#disposalListeners.indexOf(listener);
        if (at !== -1) {
          this.#disposalListeners.splice(at, 1);
        }
      },
    };
  }

  /**
   * Calls `listener` after {@link free} changes a chunk's generation, passing
   * its first index and index count. {@link reset} and region disposal do
   * not call the listener. Dispose the returned subscription when its owner
   * ends before the region; otherwise the region retains the listener. The
   * listener must not throw.
   *
   * @throws ASTRegionDisposedError when the region is disposed already.
   */
  onFree(listener: ASTChunkFreeListener): Disposable {
    if (this.#disposed) {
      throw new ASTRegionDisposedError(this.id);
    }
    this.#freeListeners.push(listener);
    return {
      [Symbol.dispose]: () => {
        const at = this.#freeListeners.indexOf(listener);
        if (at !== -1) {
          this.#freeListeners.splice(at, 1);
        }
      },
    };
  }

  /**
   * Changes the generation of every chunk, drops the buffers, and calls the
   * listeners of {@link onDispose}, which the region then holds no longer.
   * The region drops the listeners of {@link onFree} without calling them.
   * Every listener is called; when listeners throw, the first error is
   * thrown after the last listener returned.
   */
  [Symbol.dispose](): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    if (!this.#adopted) {
      for (let index = 0; index < this.#chunks.length; index++) {
        const chunk = this.#chunks[index]!;
        if (chunk.index === index) {
          chunk.free();
        }
      }
    }
    this.#chunks = [];
    this.#open = null;
    this.#empty.length = 0;
    this.#count(-this.#bytes);
    if (this.#counted !== null) {
      collectedRegions.unregister(this.#counted);
    }
    this.#bytes = 0;
    this.#freeListeners = [];
    const listeners = this.#disposalListeners;
    this.#disposalListeners = [];
    let failed = false;
    let failure: unknown;
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
    }
    if (failed) {
      throw failure;
    }
  }
}

function powerOfTwo(value: number): number {
  return 2 ** Math.ceil(Math.log2(value));
}

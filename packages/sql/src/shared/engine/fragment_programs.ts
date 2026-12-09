import type { ASTFragment } from '../ast/ast_fragment.ts';
import type { ASTRegion } from '../ast/ast_region.ts';
import { astChunkOf } from '../ast/ast_words.ts';
import { nodeAccounting } from '../node_accounting.ts';
import { InMemoryFragmentProgram } from '../plan/in_memory_fragment_program.ts';
import { MAX_NESTING_DEPTH } from '../plan/plan_nesting_depth.ts';
import type { PlanBody, PlanLowered } from '../plan/untyped_plan.ts';
import { NO_CURSOR, NULL_OPERAND, type Cursor } from './cursor.ts';
import type { PlanOperand, StatementReader } from './statement_reader.ts';

/**
 * The program an operation record of a kept fragment has for one expression
 * lowering: the operations of the expression as a fragment body, and the
 * record of each argument the body reads. The body does not depend on where
 * the fragment is used; a use plans each leaf in its own environment and
 * scope to build the arguments. A leaf is a name, a constant, a parameter,
 * an aggregate call, a window call, a hole, a reference to another fragment,
 * or a record the planner has no reading for.
 */
export interface KeptFragmentProgram {
  /** The `StatementReader.lowering` the body was planned with. */
  readonly lowering: object;
  /**
   * The program of the body, whose `argument` leaves read the leaves by
   * index, or `null` when the record keeps no program: its expression does
   * not plan as an operation without its environment, a leaf lies outside
   * its fragment, or its lowering read a hole, a reference or a composition
   * that is no leaf (see {@link FragmentPrograms}).
   */
  readonly program: InMemoryFragmentProgram | null;
  /**
   * Each argument's record, as `StatementReader.local` identifies it, or
   * `NULL_OPERAND` for the constant `NULL`; equal records are one argument.
   */
  readonly leaves: readonly number[];
  /** Whether a leaf is a hole or a reference, whose value each use checks with `StatementReader.isValue`. */
  readonly indirect: boolean;
  /** The greatest nesting depth of a leaf below the record. */
  readonly height: number;
}

/**
 * The programs of the records of one chunk, and the plans of the statements
 * whose root fragment the chunk holds, valid while the chunk has
 * `generation`.
 */
interface ChunkPrograms<Plans> {
  generation: number;
  readonly programs: Map<number, KeptFragmentProgram>;
  /** The plans of each statement by the offset of its root fragment; `null` until one is kept. */
  statements: Map<number, Plans> | null;
}

/** The programs of the records of one region. */
interface RegionPrograms<Plans> {
  /**
   * The subscription to the disposal of the region, from the first
   * {@link FragmentPrograms.follow} of it. It is `null` for a region that
   * no such call named, which is every region of a worker: a worker's
   * holder reports the disposal of its views (`RegionValues.release`).
   */
  subscription: Disposable | null;
  /** The subscription to chunk frees, installed with `subscription`. */
  freeSubscription: Disposable | null;
  readonly chunks: (ChunkPrograms<Plans> | undefined)[];
}

/**
 * The fragment programs an engine keeps: for each region whose fragments
 * outlive a statement, the program of each operation record a planning read,
 * with the typed code that the program caches, and the engine's plans of
 * each statement whose root fragment the region holds, of type `Plans`
 * ({@link statementPlans}). It is a cache.
 *
 * - Owner: the engine's view of the region, which this object holds by
 *   region ID.
 * - Key: the index of the chunk and the position in the region of the word
 *   that holds the record: a field word, an element word or the root word
 *   of a fragment. One word holds one record. The plans of a statement are
 *   keyed by the chunk and offset of its root fragment.
 * - Release: engines that read regions in place subscribe to kept regions
 *   with {@link follow}. A chunk-free notification drops programs and plans
 *   for its indexes; region disposal drops every program. Workers call
 *   {@link freeChunk} and {@link release} when the owner frees a chunk or
 *   their holder drops a region view. A read also drops programs when the
 *   chunk generation changed. Disposing this object removes its subscriptions
 *   and cached programs.
 * - Validity: a program is filed under the generation that the statement
 *   names for the record's chunk, and only when the chunk still has that
 *   generation after the program was planned. A program planned from a
 *   chunk that its region freed and reused meanwhile is used for that
 *   planning and not kept.
 * - Bound: none beyond the operation records that plannings read and the
 *   root fragments of the statements that the engine kept plans for.
 *
 * A record of a run's region keeps nothing here; its program serves one
 * planning, and a statement whose root lies in a run's region keeps no
 * plans.
 *
 * A program is kept only when it reads the same way in every use of its
 * fragment. The body is planned without a composition environment, and
 * every word that the planning reads through a hole, a reference to another
 * fragment or a composition must be a leaf of the body, which each use
 * plans in its own environment. A record whose lowering reads such a word
 * in another way, for example as the argument list of a call or as the
 * count of an interval, keeps no program and is planned for each planning.
 */
export class FragmentPrograms<Plans = unknown> implements Disposable {
  readonly #regions = new Map<number, RegionPrograms<Plans>>();
  #disposed = false;

  /**
   * The program of the operation record `head`, which lies in a kept region
   * (`StatementReader.keptRegion`), for the reader's expression lowering. It
   * is planned on the first read, and again when the kept program was
   * planned with another lowering.
   */
  kept(reader: StatementReader, head: Cursor): KeptFragmentProgram {
    const region = reader.keptRegion(head);
    let held = this.#regions.get(region);
    if (held === undefined) {
      held = { subscription: null, freeSubscription: null, chunks: [] };
      this.#regions.set(region, held);
    }
    const entry = chunkPrograms(held, reader.chunk(head), reader.chunkGeneration(head));
    const generation = entry.generation;
    const key = reader.local(head, head);
    let kept = entry.programs.get(key);
    nodeAccounting?.engine?.recordFragmentProgram(
      kept !== undefined && kept.lowering === reader.lowering,
    );
    if (kept === undefined || kept.lowering !== reader.lowering) {
      kept = new KeptPlanning(reader, reader.detached(head)).planned();
      // A worker reads a shared region in place, so the owner can free and
      // reuse the chunk while a planning reads it. The program is kept only
      // when the chunk still has the generation the statement names for it.
      if (reader.chunkGenerationNow(head) === generation) {
        entry.programs.set(key, kept);
      }
    }
    return kept;
  }

  /**
   * The plans kept for the statement whose root fragment is `root`, or
   * `undefined` when none are kept. A root of a run's region, a stale root
   * and a root of a region that is disposed have none. A read drops the
   * programs and plans of the root's chunk index when the chunk's generation
   * changed.
   */
  statementPlans(root: ASTFragment): Plans | undefined {
    const { region } = root;
    if (!region.kept || root.stale) {
      return undefined;
    }
    const held = this.#regions.get(region.id);
    if (held === undefined) {
      return undefined;
    }
    const chunk = astChunkOf(root.offset);
    const entry = held.chunks[chunk];
    if (entry === undefined) {
      return undefined;
    }
    if (entry.generation !== root.generation) {
      chunkPrograms(held, chunk, root.generation);
      return undefined;
    }
    return entry.statements?.get(root.offset);
  }

  /**
   * Keeps `plans` for the statement whose root fragment is `root`, when the
   * root lies in a kept region and its chunk still has the generation of
   * the root, and returns whether it did. The plans then go with the root's
   * chunk and region, as the programs of its records do. A disposed object
   * keeps nothing.
   */
  keepStatementPlans(root: ASTFragment, plans: Plans): boolean {
    const { region } = root;
    if (this.#disposed || !region.kept || root.stale) {
      return false;
    }
    let held = this.#regions.get(region.id);
    if (held === undefined) {
      held = { subscription: null, freeSubscription: null, chunks: [] };
      this.#regions.set(region.id, held);
    }
    const entry = chunkPrograms(held, astChunkOf(root.offset), root.generation);
    (entry.statements ??= new Map()).set(root.offset, plans);
    return true;
  }

  /**
   * Drops every program of the region `region`, whose view a worker's
   * holder dropped.
   */
  release(region: number): void {
    const held = this.#regions.get(region);
    if (held !== undefined) {
      held.subscription?.[Symbol.dispose]();
      held.freeSubscription?.[Symbol.dispose]();
      this.#regions.delete(region);
    }
  }

  /**
   * Drops programs and plans for `indexes` chunk indexes starting at
   * `chunk` in `region`. Workers call this for each chunk in a `freeChunks`
   * control.
   */
  freeChunk(region: number, chunk: number, indexes: number): void {
    const held = this.#regions.get(region);
    if (held !== undefined) {
      dropChunkPrograms(held.chunks, chunk, indexes);
    }
  }

  /**
   * Subscribes to the disposal of each kept region of `regions` that no
   * earlier call named, so that the programs of the region are dropped when
   * its owner disposes it. An engine that reads its caller's regions in
   * place passes the regions of each statement before it plans the
   * statement. A region that is disposed already is not named: the planning
   * of its statement throws `ASTRegionDisposedError`.
   */
  follow(regions: readonly ASTRegion[]): void {
    if (this.#disposed) {
      return;
    }
    const held = this.#regions;
    for (const region of regions) {
      if (!region.kept || region.disposed) {
        continue;
      }
      let programs = held.get(region.id);
      if (programs === undefined) {
        programs = { subscription: null, freeSubscription: null, chunks: [] };
        held.set(region.id, programs);
      }
      if (programs.subscription === null) {
        const { chunks } = programs;
        programs.subscription = region.onDispose(() => {
          held.delete(region.id);
        });
        programs.freeSubscription = region.onFree((chunk, indexes) => {
          dropChunkPrograms(chunks, chunk, indexes);
        });
      }
    }
  }

  /** Removes the subscriptions of {@link follow} and drops every program. */
  [Symbol.dispose](): void {
    this.#disposed = true;
    for (const { subscription, freeSubscription } of this.#regions.values()) {
      subscription?.[Symbol.dispose]();
      freeSubscription?.[Symbol.dispose]();
    }
    this.#regions.clear();
  }
}

/**
 * The programs of chunk index `chunk` of `held` under `generation`: an empty
 * entry for an index without one, and an emptied one for an index whose
 * chunk had another generation.
 */
function chunkPrograms<Plans>(
  held: RegionPrograms<Plans>,
  chunk: number,
  generation: number,
): ChunkPrograms<Plans> {
  const { chunks } = held;
  let entry = chunks[chunk];
  if (entry === undefined) {
    entry = chunks[chunk] = { generation, programs: new Map(), statements: null };
  } else if (entry.generation !== generation) {
    entry.generation = generation;
    entry.programs.clear();
    entry.statements = null;
  }
  return entry;
}

/** Drops programs and plans for `indexes` chunk indexes starting at `chunk`. */
function dropChunkPrograms<Plans>(
  chunks: (ChunkPrograms<Plans> | undefined)[],
  chunk: number,
  indexes: number,
): void {
  const end = Math.min(chunk + indexes, chunks.length);
  for (let index = chunk; index < end; index++) {
    chunks[index] = undefined;
  }
}

/** One planning of a kept program, without a composition environment. */
class KeptPlanning {
  readonly #reader: StatementReader;
  readonly #head: Cursor;
  readonly #leaves: number[] = [];
  /** The cursor of each word that the planning read through a hole, a reference or a composition. */
  readonly #indirectReads: Cursor[] = [];
  #indirect = false;
  #height = 0;
  #depth = 0;
  /** Whether every leaf lies in the head's fragment and nothing was refused. */
  #keepable = true;

  constructor(reader: StatementReader, head: Cursor) {
    this.#reader = reader;
    this.#head = head;
  }

  planned(): KeptFragmentProgram {
    const reader = this.#reader;
    let lowered: PlanLowered | undefined;
    reader.watchIndirectReads(this.#indirectReads);
    try {
      lowered = this.#lower(this.#head);
    } finally {
      reader.watchIndirectReads(null);
    }
    const body =
      lowered === undefined || !this.#keepable || !this.#readsOnlyLeaves()
        ? undefined
        : keptBody(lowered);
    return {
      lowering: reader.lowering,
      program:
        body !== undefined && 'apply' in body ? new InMemoryFragmentProgram(body, true) : null,
      leaves: this.#leaves,
      indirect: this.#indirect,
      height: this.#height,
    };
  }

  /**
   * Whether every hole, reference and composition that the planning read is
   * a leaf. A use plans a leaf in its own environment; any other such word
   * decided the body in a way that a use cannot repeat.
   */
  #readsOnlyLeaves(): boolean {
    const reader = this.#reader;
    const leaves = this.#leaves;
    for (const read of this.#indirectReads) {
      if (!leaves.includes(reader.local(this.#head, read))) {
        return false;
      }
    }
    return true;
  }

  #lower(expression: Cursor): PlanLowered | undefined {
    if (this.#depth >= MAX_NESTING_DEPTH) {
      return undefined;
    }
    this.#depth++;
    const lowered = this.#reader.lower(expression, this.#operand);
    this.#depth--;
    if (lowered !== undefined && typeof lowered === 'object' && 'refused' in lowered) {
      // The use plans the expression in its environment, which records the refusal.
      this.#keepable = false;
      return undefined;
    }
    return lowered;
  }

  readonly #operand: PlanOperand = (operand) => {
    const reader = this.#reader;
    if (operand === NULL_OPERAND) {
      return this.#leaf(NULL_OPERAND, false);
    }
    if (operand === NO_CURSOR) {
      // The record holds this operand only behind a hole that a composition binds.
      return undefined;
    }
    const indirect = reader.indirect(operand);
    if (!indirect) {
      const reads = this.#indirectReads;
      const mark = reads.length;
      const form = reader.expressionForm(operand);
      if (form === 'operation') {
        return this.#lower(operand);
      }
      if (form === 'query') {
        return undefined;
      }
      // A use reads the form of a leaf again, so what the form read here does
      // not count. The reader forgets the form, so a later read of it counts.
      reads.length = mark;
      reader.watchIndirectReads(reads);
    }
    const local = reader.local(this.#head, operand);
    if (local === -1) {
      // A use cannot address a leaf outside the fragment.
      this.#keepable = false;
      return undefined;
    }
    return this.#leaf(local, indirect);
  };

  /** The argument that reads the leaf `local`; equal leaves are one argument. */
  #leaf(local: number, indirect: boolean): PlanLowered {
    this.#indirect ||= indirect;
    this.#height = Math.max(this.#height, this.#depth);
    const leaves = this.#leaves;
    let index = leaves.indexOf(local);
    if (index === -1) {
      index = leaves.push(local) - 1;
    }
    return { argument: { index } };
  }
}

/**
 * `lowered` as a fragment body, or `undefined` when it holds a statement
 * expression, which only an operand planned in a statement's planning is.
 */
function keptBody(lowered: PlanLowered): PlanBody | undefined {
  if (typeof lowered === 'number') {
    return undefined;
  }
  if ('argument' in lowered) {
    return lowered;
  }
  const { op, arguments: operands } = lowered.apply;
  const children = new Array<PlanBody>(operands.length);
  for (let index = 0; index < operands.length; index++) {
    const child = keptBody(operands[index]!);
    if (child === undefined) {
      return undefined;
    }
    children[index] = child;
  }
  return { apply: { op, arguments: children } };
}

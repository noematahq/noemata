import type { AnalysisContext } from '../analysis_context.ts';
import type { NodeRead } from '../node_read.ts';
import type { QueryNode } from '../query_node.ts';
import type { QueryParser } from '../query_parser.ts';
import type { LevelReferences } from './references.ts';
import { referencedNames } from './references.ts';
import { readNames } from './user_query.ts';

/**
 * The names a body could reference, as `WITH` entries are keyed: a qualified
 * column by its leaf and its joined form, a qualified `FROM` table by its
 * joined form only, and a nested compile level by nothing, because its own
 * compile binds what it reads. `undefined` when the body holds text the
 * dialect cannot read, so a reach that visits it keeps every entry.
 */
export type EntryReferences = ReadonlySet<string> | undefined;

/** The references of a body that references no name, such as a literal. */
export const NO_REFERENCES: EntryReferences = new Set();

const ENTRY_NAMES = {
  levels: 'contextless',
  values: 'leaf_and_joined',
  relations: 'joined',
} as const;

/** The {@link EntryReferences} of `node`, or of a read in its environment, from one walk. */
export function entryReferences(node: QueryNode | NodeRead, parser: QueryParser): EntryReferences {
  const { names, opaque } = readNames(node, parser, ENTRY_NAMES);
  return opaque ? undefined : names;
}

/** The {@link EntryReferences} of a body whose own level `level` holds, walked already. */
export function entryReferencesOf(
  level: LevelReferences,
  context: AnalysisContext,
): EntryReferences {
  const { names, opaque } = referencedNames(level, context, ENTRY_NAMES);
  return opaque ? undefined : names;
}

/** A `WITH` entry by the name it is bound to, with the references of its body. */
export interface EntryReach {
  name: string;
  references: EntryReferences;
}

/**
 * Determine which `WITH` entries are reachable — transitively — from a root
 * whose references are `root`, so unreferenced entries can be dropped before
 * rendering. An entry is reachable when its name is referenced by the root or
 * by the body of another reachable entry.
 *
 * References over-approximate (see {@link EntryReferences}), so a referenced
 * entry is never dropped; at worst an unused one is retained. A name bound
 * more than once (a CSE and a CTE sharing a name) reads the references of all
 * its bodies. If the root or any reachable body cannot be analysed, every
 * entry name is returned and nothing is pruned.
 */
export function findReachableExpressions(
  root: EntryReferences,
  entries: ReadonlyArray<EntryReach>,
): Set<string> {
  const reach = new Reachability(() => {});
  for (const entry of entries) {
    reach.add(entry.name, entry.references);
  }
  reach.visit(root);
  return reach.settle() ?? reach.names();
}

/**
 * Tracks the names referenced by visited roots and the references of their
 * entry bodies. Bodies can be added while the reach runs. `onReference` runs
 * once per name and may add bodies for that name or another name. Bodies
 * added for a name that was already referenced are also read.
 */
export class Reachability {
  readonly #onReference: (name: string) => void;
  readonly #bodies = new Map<string, EntryReferences[]>();
  readonly #referenced = new Set<string>();
  /** The references of bodies of referenced names, read in order by {@link settle}. */
  readonly #pending: EntryReferences[] = [];
  #analysable = true;

  constructor(onReference: (name: string) => void) {
    this.#onReference = onReference;
  }

  /** Adds a body of the entry `name` that references `references`. */
  add(name: string, references: EntryReferences): void {
    const bodies = this.#bodies.get(name);
    if (bodies === undefined) {
      this.#bodies.set(name, [references]);
    } else {
      bodies.push(references);
    }
    if (this.#referenced.has(name)) {
      this.#pending.push(references);
    }
  }

  /** Marks `name` as referenced. */
  reference(name: string): void {
    if (this.#referenced.has(name)) {
      return;
    }
    this.#referenced.add(name);
    for (const references of this.#bodies.get(name) ?? []) {
      this.#pending.push(references);
    }
    this.#onReference(name);
  }

  /** Marks every name of a root's `references` as referenced. */
  visit(references: EntryReferences): void {
    this.#referenceAll(references);
  }

  #referenceAll(references: EntryReferences): void {
    if (references === undefined) {
      this.#analysable = false;
      return;
    }
    for (const reference of references) {
      this.reference(reference);
    }
  }

  /**
   * Reads the bodies of referenced names until no new name is referenced,
   * and returns the referenced names that have a body. Returns `undefined`
   * when a visited root or body cannot be analysed.
   */
  settle(): Set<string> | undefined {
    for (let head = 0; head < this.#pending.length && this.#analysable; head++) {
      this.#referenceAll(this.#pending[head]);
    }
    if (!this.#analysable) {
      return undefined;
    }
    const reachable = new Set<string>();
    for (const name of this.#referenced) {
      if (this.#bodies.has(name)) {
        reachable.add(name);
      }
    }
    return reachable;
  }

  /** Every name with a body. */
  names(): Set<string> {
    return new Set(this.#bodies.keys());
  }
}

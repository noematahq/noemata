import type { QueryInterningTable } from './query_interning_table.ts';
import type { QueryNode } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import type { SlotBinding } from './query_template_slot.ts';

/**
 * An object that keeps query nodes, syntaxes or templates outside the body
 * of a query node: a tier node, or an object that a tier node keeps.
 */
export interface InternedHolder {
  /**
   * Passes each kept value that holds a query node, a syntax or a template
   * to `mark` ({@link InternedMark.value}). A class declares the method next
   * to its fields and names every field that holds one. It builds no kept
   * value: a value that the holder has not built yet is not passed. It
   * passes no function: a kept function keeps its nodes in fields that the
   * method passes, and the method skips a function that captures no node.
   */
  markInterned(mark: InternedMark): void;
}

/** The names of the fields of the object type `T`, or of each object member of the union `T`. */
type FieldName<T> = T extends object ? keyof T : never;

/**
 * What a typed mark does with each field of an object type: `'mark'` for a
 * field that it passes to the mark, and `'skip'` for a field that holds no
 * query node, syntax, template or {@link InternedHolder}.
 */
type FieldMarks<T> = Readonly<Record<FieldName<T>, 'mark' | 'skip'>>;

/** The names that `F` gives `'mark'`. */
type MarkedName<F> = { [K in keyof F]: F[K] extends 'mark' ? K : never }[keyof F];

/**
 * The parameter of a typed mark of the plain object type `T`: the fields of
 * `T` that `F` gives `'mark'`. `F` lists every field of `T` in declaration
 * order. A mark function whose `F` lacks a field of `T` does not compile,
 * and one whose `F` names a field that `T` no longer has receives `never`.
 * The function destructures the parameter, so the unused-variable rule
 * reports a field that is given `'mark'` and not passed to the mark.
 */
export type MarkedFields<T extends object, F extends FieldMarks<T>> = [keyof F] extends [keyof T]
  ? Pick<T, Extract<keyof T, MarkedName<F>>>
  : never;

/**
 * The parameter of a typed mark of a union `T` of object types, which the
 * mark function narrows by the field that names each member: `T` itself,
 * when `F` lists every field of every object member of `T`. A function
 * whose `F` lacks a field does not compile. The type does not tell whether
 * the function passes a field that `F` gives `'mark'`: the function ends
 * with a branch that reads the last member, so a member added to `T` does
 * not compile there until a branch takes it.
 */
export type MarkedVariants<T, F extends FieldMarks<T>> = [keyof F] extends [FieldName<T>]
  ? T
  : never;

/**
 * Passes the nodes that a template slot binds to `mark`: a node, or each
 * node of a list. A level context holds no node.
 */
export function markSlotBinding(binding: SlotBinding, mark: InternedMark): void {
  if (binding instanceof QueryNodeBase) {
    mark.node(binding);
  } else if (Array.isArray(binding)) {
    for (const element of binding as readonly QueryNode[]) {
      mark.node(element);
    }
  }
}

/**
 * The largest epoch of a mark: the stamp of a node holds 25 bits (see
 * `MARK_SHIFT` in `query_node_base.ts`).
 */
const MAX_EPOCH = 2 ** 25 - 1;

/** The epoch of the latest mark of the process. */
let latestEpoch = 0;

/** The built-in classes whose instances hold no query node. */
const DATA_CLASSES: readonly (abstract new (...args: never) => object)[] = [
  Date,
  RegExp,
  Error,
  ArrayBuffer,
  URL,
];

/**
 * One mark of the interned nodes and syntaxes that the live owners of an
 * interning table reach. The owner of the table passes each live owner to
 * {@link value}, and `QueryInterningTable.release` then deletes the entries
 * the mark did not reach.
 *
 * The mark stamps each node, syntax and template it visits with its
 * {@link epoch}, and returns at once from a stamped one, so it enters each
 * node once. It also returns at once from a node of a table above the marked
 * table, which holds no node of the marked table. It enters an uncached node
 * and a node of a table below, which may hold nodes of the marked table.
 *
 * The epoch is a process-wide counter of 25 bits. After 33 million marks it
 * starts again at 1. A node that no mark reached since the mark with the
 * same epoch of the previous cycle then reads as visited, and the entries
 * that only this node holds are released while it holds them.
 */
export class InternedMark {
  /** The marked table. */
  readonly table: QueryInterningTable;
  /** The level of the marked table (`QueryInterningTable.level`). */
  readonly level: number;
  /** The stamp of this mark, which differs from the stamp of every other mark of the cycle. */
  readonly epoch: number;

  /** A mark of `table`. */
  constructor(table: QueryInterningTable) {
    this.table = table;
    this.level = table.level;
    latestEpoch = latestEpoch === MAX_EPOCH ? 1 : latestEpoch + 1;
    this.epoch = latestEpoch;
  }

  /**
   * Whether no mark was created after this one. A later mark of any table
   * stamps the nodes it visits again, so only the latest mark tells which
   * nodes it visited.
   */
  get latest(): boolean {
    return this.epoch === latestEpoch;
  }

  /** Marks `node` and what it holds. */
  node(node: QueryNodeBase<string, unknown>): void {
    QueryNodeBase.markIn(node, this);
  }

  /** Marks what `holder` keeps. */
  holder(holder: InternedHolder): void {
    holder.markInterned(this);
  }

  /**
   * Marks the query nodes, syntaxes and templates that `value` holds:
   * `value` itself when it is a query node or an {@link InternedHolder}, and
   * otherwise what its array elements, its `Map` keys and values, its `Set`
   * elements and the own properties of a plain object hold. It cannot enter
   * a function, a promise, a weak collection or an instance of another
   * class, and passes each to {@link unentered}.
   */
  value(value: unknown): void {
    if (typeof value === 'object') {
      if (value !== null) {
        this.#object(value);
      }
    } else if (typeof value === 'function') {
      this.unentered(value);
    }
  }

  /**
   * Receives a value that {@link value} met and cannot enter. The mark of a
   * release ignores it. The recording mark of the tests counts it, so that a
   * test fails for a kept value that holds nodes where no mark reads them.
   */
  protected unentered(_value: object): void {}

  /** {@link value} for an object. Arrays and plain objects are tested first: they are most of what a holder keeps. */
  #object(value: object): void {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) {
        this.value(value[index]);
      }
      return;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      for (const key in value) {
        this.value((value as Record<string, unknown>)[key]);
      }
      return;
    }
    if (value instanceof QueryNodeBase) {
      this.node(value);
      return;
    }
    if (typeof (value as Partial<InternedHolder>).markInterned === 'function') {
      this.holder(value as InternedHolder);
      return;
    }
    if (value instanceof Map) {
      for (const [key, element] of value) {
        this.value(key);
        this.value(element);
      }
      return;
    }
    if (value instanceof Set) {
      for (const element of value) {
        this.value(element);
      }
      return;
    }
    if (!ArrayBuffer.isView(value) && !DATA_CLASSES.some((type) => value instanceof type)) {
      this.unentered(value);
    }
  }
}

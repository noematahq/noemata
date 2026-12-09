import type { InMemoryValueType } from './in_memory_type.ts';
import type { InMemoryAggregateOp } from './in_memory_type_rules.ts';
import type { InMemoryLiteralValue } from './query_plan.ts';
import type { NameReads } from './untyped_plan.ts';

/**
 * The expressions of one statement plan as flat records in `ops`, each read
 * by the offset of its first slot. A record is its kind followed by its
 * fields; a field that holds a value other than a small integer holds the
 * index of the value in `values`, and a field that holds an expression holds
 * the expression's offset:
 *
 * - {@link NAME}: `identifier`, the {@link NameReads} kind (`READS_*`), and
 *   for `shadowed` the index of `projects` (-1 for `null`), for `binding` the
 *   body index (-1 for `null`) and `column_first` (0 or 1).
 * - {@link CONSTANT}: `value`, `type`, and the id the planner gave the constant.
 * - {@link PARAMETER}: the execution parameter index, and `type` (-1 when
 *   the hole types from the execution's value).
 * - {@link AGGREGATE}: `op`, the `FILTER` condition (-1 without one), the
 *   argument count, then the arguments.
 * - {@link OUTPUT} and {@link WINDOW}: the select item or window index.
 * - {@link ARRAY_JOIN}: no field; the element of the select's array join.
 * - {@link FRAGMENT}: the fragment index, the argument count, then the
 *   arguments.
 *
 * Every argument of a record precedes the record. The plan travels to a
 * worker as these two arrays, and the typer reads them in place.
 */
export interface PlanCode {
  readonly ops: Int32Array;
  readonly values: readonly unknown[];
}

export const NAME = 0;
export const CONSTANT = 1;
export const PARAMETER = 2;
export const AGGREGATE = 3;
export const OUTPUT = 4;
export const WINDOW = 5;
export const FRAGMENT = 6;
export const ARRAY_JOIN = 7;

export const READS_COLUMN = 0;
export const READS_SHADOWED = 1;
export const READS_BINDING = 2;

/** The slot after a {@link FRAGMENT} record's kind that holds argument `index`. */
export const FRAGMENT_ARGUMENTS = 3;
/** The slot after an {@link AGGREGATE} record's kind that holds argument `index`. */
export const AGGREGATE_ARGUMENTS = 4;

/** The number of slots of each record kind other than the arguments. */
const SLOTS = [5, 4, 3, AGGREGATE_ARGUMENTS, 2, 2, FRAGMENT_ARGUMENTS, 1];

/** The code of a plan without expressions. */
export const EMPTY_PLAN_CODE: PlanCode = { ops: new Int32Array(0), values: [] };

/** The identifier of the {@link NAME} record at `at`. */
export function nameIdentifier(code: PlanCode, at: number): string | readonly string[] {
  return code.values[code.ops[at + 1]!] as string | readonly string[];
}

/**
 * Calls `visit` with the identifier of each {@link NAME} record of `code`,
 * and with the identifier that a `shadowed` name projects.
 */
export function forEachNameIdentifier(
  code: PlanCode,
  visit: (identifier: string | readonly string[]) => void,
): void {
  const { ops, values } = code;
  let at = 0;
  while (at < ops.length) {
    const kind = ops[at]!;
    if (kind === NAME) {
      visit(values[ops[at + 1]!] as string | readonly string[]);
      if (ops[at + 2] === READS_SHADOWED && ops[at + 3] !== -1) {
        visit(values[ops[at + 3]!] as string | readonly string[]);
      }
    }
    at += SLOTS[kind]! + (kind === AGGREGATE ? ops[at + 3]! : kind === FRAGMENT ? ops[at + 2]! : 0);
  }
}

/** The constant or parameter type a record field at `slot` names, or `null` for -1. */
export function codeType(code: PlanCode, slot: number): InMemoryValueType | null {
  const index = code.ops[slot]!;
  return index === -1 ? null : (code.values[index] as InMemoryValueType);
}

/** The literal of the {@link CONSTANT} record at `at`, with its node's id. */
export function constantLiteral(code: PlanCode, at: number): InMemoryLiteralValue {
  return {
    value: code.values[code.ops[at + 1]!] as InMemoryLiteralValue['value'],
    id: code.ops[at + 3]!,
  };
}

/** The `op` of the {@link AGGREGATE} record at `at`. */
export function aggregateOp(code: PlanCode, at: number): InMemoryAggregateOp {
  return code.values[code.ops[at + 1]!] as InMemoryAggregateOp;
}

/**
 * Builds the {@link PlanCode} of one planning. Each builder method appends
 * one record and returns its offset. A record whose arguments the planner
 * collects while it plans them takes them from the argument stack: the
 * caller pushes each argument with {@link push} after {@link mark}, and the
 * record pops them.
 */
export class PlanCodeBuilder {
  /**
   * The record and argument stack buffers of the last builder that
   * finished, which the next builder of the thread writes into, so a
   * planning allocates no buffer once the buffers fit the largest plan.
   * {@link finish} copies the records out.
   */
  static #spare: { ops: Int32Array; stack: Int32Array } | null = null;
  #ops: Int32Array;
  #length = 0;
  readonly #values: unknown[] = [];
  #stack: Int32Array;
  #top = 0;

  constructor() {
    const spare = PlanCodeBuilder.#spare;
    PlanCodeBuilder.#spare = null;
    this.#ops = spare?.ops ?? new Int32Array(1024);
    this.#stack = spare?.stack ?? new Int32Array(64);
  }

  /** The kind of the record at `at`. */
  kind(at: number): number {
    return this.#ops[at]!;
  }

  name(identifier: string | readonly string[], reads: NameReads): number {
    const at = this.#reserve(5);
    const ops = this.#ops;
    ops[at] = NAME;
    ops[at + 1] = this.#value(identifier);
    if ('column' in reads) {
      ops[at + 2] = READS_COLUMN;
      ops[at + 3] = -1;
      ops[at + 4] = 0;
    } else if ('shadowed' in reads) {
      const { projects } = reads.shadowed;
      ops[at + 2] = READS_SHADOWED;
      ops[at + 3] = projects === null ? -1 : this.#value(projects);
      ops[at + 4] = 0;
    } else {
      const { body, column_first } = reads.binding;
      ops[at + 2] = READS_BINDING;
      ops[at + 3] = body ?? -1;
      ops[at + 4] = column_first ? 1 : 0;
    }
    return at;
  }

  constant(value: InMemoryLiteralValue['value'], type: InMemoryValueType, id: number): number {
    const at = this.#reserve(4);
    const ops = this.#ops;
    ops[at] = CONSTANT;
    ops[at + 1] = this.#value(value);
    ops[at + 2] = this.#value(type);
    ops[at + 3] = id;
    return at;
  }

  parameter(index: number, type: InMemoryValueType | null): number {
    const at = this.#reserve(3);
    const ops = this.#ops;
    ops[at] = PARAMETER;
    ops[at + 1] = index;
    ops[at + 2] = type === null ? -1 : this.#value(type);
    return at;
  }

  output(index: number): number {
    return this.#indexed(OUTPUT, index);
  }

  window(index: number): number {
    return this.#indexed(WINDOW, index);
  }

  /** A read of the element of the array join of the select whose clause holds it. */
  arrayJoin(): number {
    const at = this.#reserve(SLOTS[ARRAY_JOIN]!);
    this.#ops[at] = ARRAY_JOIN;
    return at;
  }

  aggregate(op: InMemoryAggregateOp, filter: number | null, args: readonly number[]): number {
    const count = args.length;
    const at = this.#reserve(AGGREGATE_ARGUMENTS + count);
    const ops = this.#ops;
    ops[at] = AGGREGATE;
    ops[at + 1] = this.#value(op);
    ops[at + 2] = filter ?? -1;
    ops[at + 3] = count;
    for (let index = 0; index < count; index++) {
      ops[at + AGGREGATE_ARGUMENTS + index] = args[index]!;
    }
    return at;
  }

  /** The top of the argument stack, from which {@link fragment} pops the arguments pushed after it. */
  mark(): number {
    return this.#top;
  }

  push(argument: number): void {
    if (this.#top === this.#stack.length) {
      const grown = new Int32Array(this.#stack.length * 2);
      grown.set(this.#stack);
      this.#stack = grown;
    }
    this.#stack[this.#top++] = argument;
  }

  /** The argument at `index` of the argument stack. */
  pushed(index: number): number {
    return this.#stack[index]!;
  }

  /** Drops the arguments pushed after `mark`. */
  release(mark: number): void {
    this.#top = mark;
  }

  /** The use of fragment `index` applied to the arguments pushed after `mark`, which it pops. */
  fragment(index: number, mark: number): number {
    const count = this.#top - mark;
    const at = this.#reserve(FRAGMENT_ARGUMENTS + count);
    const ops = this.#ops;
    ops[at] = FRAGMENT;
    ops[at + 1] = index;
    ops[at + 2] = count;
    ops.set(this.#stack.subarray(mark, this.#top), at + FRAGMENT_ARGUMENTS);
    this.#top = mark;
    return at;
  }

  /**
   * Whether the records at `left` and `right` are equal field by field, with
   * the values they name compared with `Object.is`; constants of different
   * ids with one value are equal.
   */
  same(left: number, right: number): boolean {
    if (left === right) {
      return true;
    }
    const ops = this.#ops;
    const kind = ops[left]!;
    if (kind !== ops[right]) {
      return false;
    }
    const values = this.#values;
    switch (kind) {
      case NAME:
        return (
          sameIdentifier(values[ops[left + 1]!], values[ops[right + 1]!]) &&
          ops[left + 2] === ops[right + 2] &&
          (ops[left + 2] === READS_SHADOWED
            ? sameIdentifier(
                valueOrNull(values, ops[left + 3]!),
                valueOrNull(values, ops[right + 3]!),
              )
            : ops[left + 3] === ops[right + 3]) &&
          ops[left + 4] === ops[right + 4]
        );
      case CONSTANT:
        return (
          Object.is(values[ops[left + 1]!], values[ops[right + 1]!]) &&
          values[ops[left + 2]!] === values[ops[right + 2]!]
        );
      case PARAMETER:
        return (
          ops[left + 1] === ops[right + 1] &&
          valueOrNull(values, ops[left + 2]!) === valueOrNull(values, ops[right + 2]!)
        );
      case OUTPUT:
      case WINDOW:
        return ops[left + 1] === ops[right + 1];
      case ARRAY_JOIN:
        return true;
      case AGGREGATE:
        return (
          values[ops[left + 1]!] === values[ops[right + 1]!] &&
          this.#sameOptional(ops[left + 2]!, ops[right + 2]!) &&
          this.#sameArguments(left, right, AGGREGATE_ARGUMENTS)
        );
      default:
        return (
          ops[left + 1] === ops[right + 1] && this.#sameArguments(left, right, FRAGMENT_ARGUMENTS)
        );
    }
  }

  /**
   * The code of the records built so far. The builder hands its buffers to
   * the next builder, so it builds nothing after this call.
   */
  finish(): PlanCode {
    const code = { ops: this.#ops.slice(0, this.#length), values: this.#values };
    PlanCodeBuilder.#spare = { ops: this.#ops, stack: this.#stack };
    return code;
  }

  #sameOptional(left: number, right: number): boolean {
    return left === -1 || right === -1 ? left === right : this.same(left, right);
  }

  #sameArguments(left: number, right: number, first: number): boolean {
    const ops = this.#ops;
    const count = ops[left + first - 1]!;
    if (count !== ops[right + first - 1]) {
      return false;
    }
    for (let index = 0; index < count; index++) {
      if (!this.same(ops[left + first + index]!, ops[right + first + index]!)) {
        return false;
      }
    }
    return true;
  }

  #indexed(kind: number, index: number): number {
    const at = this.#reserve(SLOTS[kind]!);
    this.#ops[at] = kind;
    this.#ops[at + 1] = index;
    return at;
  }

  #value(value: unknown): number {
    return this.#values.push(value) - 1;
  }

  #reserve(slots: number): number {
    const at = this.#length;
    if (at + slots > this.#ops.length) {
      const grown = new Int32Array(Math.max(this.#ops.length * 2, at + slots));
      grown.set(this.#ops.subarray(0, at));
      this.#ops = grown;
    }
    this.#length = at + slots;
    return at;
  }
}

function valueOrNull(values: readonly unknown[], index: number): unknown {
  return index === -1 ? null : values[index];
}

/** Whether two identifiers have the same parts. */
function sameIdentifier(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

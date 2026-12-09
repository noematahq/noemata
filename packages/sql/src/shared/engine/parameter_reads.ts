import {
  integerValueType,
  literalValueType,
  scalarValueType,
  type InMemoryValueType,
} from '../plan/in_memory_type.ts';
import { rowCountValue } from '../plan/in_memory_row_count.ts';
import type { InMemoryLiteral } from '../plan/query_plan.ts';
import type { QueryLogicalType } from '../query_node.ts';
import type { ParameterLiterals } from './statement_reader.ts';

/**
 * The value hole that a statement parameter's value plans as: the type of
 * the hole (`null` when the typer types it from the execution's value) and
 * the value as the executor reads it.
 */
export interface ParameterHole {
  readonly hole: InMemoryValueType | null;
  readonly value: InMemoryLiteral;
}

/**
 * The hole of a parameter with the dialect's literals `literals` and the
 * declared type `type` (`StatementReader.parameterType`) for the value
 * `value`, or `undefined` when the value does not plan. A value that the
 * statement holds as a literal plans as that literal does: number text has
 * the type of the number literal, and a string or a boolean the type of its
 * value. The hole of integer text is untyped, since the text has the type of
 * its value, and the hole of text with a fraction or an exponent is
 * `Float64` whatever its value is. Any other value plans as a value of the
 * declared type. A parameter without a declared type (`null`) types from
 * the execution's value, which plans as a literal of that value does: a
 * number that is not finite and an integer outside the 64-bit range do not
 * plan.
 */
export function parameterHole(
  literals: ParameterLiterals | null,
  type: QueryLogicalType | null | undefined,
  value: unknown,
): ParameterHole | undefined {
  const literal = literals?.literal(value);
  if (literal !== undefined) {
    if ('number' in literal) {
      const number = numberTextValue(literal.number);
      if (number === undefined) {
        return undefined;
      }
      // Integer text has the type of its value, so the planning types it from
      // the execution's value; other number text is `Float64`.
      return {
        hole: isIntegerText(literal.number) ? null : scalarValueType('number'),
        value: number,
      };
    }
    return { hole: null, value: 'string' in literal ? literal.string : literal.bool };
  }
  if (type === null) {
    return isLiteral(value) && isLiteralNumber(value) ? { hole: null, value } : undefined;
  }
  if (
    (type === 'string' && typeof value === 'string') ||
    (type === 'bool' && typeof value === 'boolean')
  ) {
    return { hole: null, value };
  }
  if (
    (type === 'int32' ||
      type === 'uint32' ||
      type === 'int64' ||
      type === 'uint64' ||
      type === 'float64') &&
    (typeof value === 'number' || typeof value === 'bigint')
  ) {
    // Reject values that already lost integer precision before planning.
    if (
      typeof value === 'number' &&
      (!Number.isFinite(value) || (type !== 'float64' && !Number.isSafeInteger(value)))
    ) {
      return undefined;
    }
    if (type === 'float64') {
      return typeof value === 'number' ? { hole: scalarValueType('number'), value } : undefined;
    }
    const integer = BigInt(value);
    const bits = type.endsWith('32') ? 32n : 64n;
    const unsigned = type.startsWith('u');
    if (
      integer < (unsigned ? 0n : -(1n << (bits - 1n))) ||
      integer >= 1n << (unsigned ? bits : bits - 1n)
    ) {
      return undefined;
    }
    return {
      hole: integerValueType(bits === 32n ? 32 : 64, !unsigned),
      value: bits === 64n ? integer : Number(value),
    };
  }
  return undefined;
}

/**
 * The value of the number text `text` as a literal holds it, or `undefined`
 * for an integer outside the 64-bit range and a number that is not finite.
 */
export function numberTextValue(text: string): number | bigint | undefined {
  if (isIntegerText(text)) {
    const integer = BigInt(text);
    if (!isLiteralInteger(integer)) {
      return undefined;
    }
    return integer >= BigInt(Number.MIN_SAFE_INTEGER) && integer <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(integer)
      : integer;
  }
  const number = Number(text);
  return Number.isFinite(number) ? number : undefined;
}

/**
 * The type the statement text gives a number literal of text `text` with
 * value `value`: text with a fraction or an exponent types as `Float64`
 * whatever its value is.
 */
export function numberTextType(text: string, value: number | bigint): InMemoryValueType {
  return isIntegerText(text) ? literalValueType(value) : scalarValueType('number');
}

function isIntegerText(text: string): boolean {
  return /^[+-]?\d+$/.test(text);
}

function isLiteral(value: unknown): value is InMemoryLiteral {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    typeof value === 'boolean'
  );
}

/**
 * Whether `value`, when it is a number, is one a literal holds: a finite
 * number, and an integer inside the 64-bit range that {@link numberTextValue}
 * accepts.
 */
function isLiteralNumber(value: InMemoryLiteral): boolean {
  if (typeof value === 'number') {
    return Number.isFinite(value) && (!Number.isInteger(value) || isLiteralInteger(BigInt(value)));
  }
  return typeof value !== 'bigint' || isLiteralInteger(value);
}

function isLiteralInteger(integer: bigint): boolean {
  return integer >= -(1n << 63n) && integer < 1n << 64n;
}

/**
 * One read of a statement parameter's value that decided a planning: what
 * the planner read of the value at {@link position}, and, for a read that
 * planned an execution parameter, its index. {@link replay} reads another
 * value the same way.
 */
export interface ParameterRead {
  readonly position: number;
  /**
   * Whether the planner reads `value` as it read the planning's value, and
   * when it does, writes the execution parameter of the read into
   * `parameters`.
   */
  replay(value: unknown, parameters: InMemoryLiteral[]): boolean;
}

/** A read of whether the statement holds a value at a parameter's position (`isBoundParameter`). */
export class PresenceRead implements ParameterRead {
  readonly position: number;
  readonly present: boolean;

  constructor(position: number, present: boolean) {
    this.position = position;
    this.present = present;
  }

  replay(value: unknown): boolean {
    return (value !== undefined) === this.present;
  }
}

/** A read of a `LIMIT` or `OFFSET` parameter as a row count (`rowCountValue`). */
export class RowCountRead implements ParameterRead {
  readonly position: number;
  /** The index of the execution parameter, or -1 for a value that is no row count. */
  readonly index: number;

  constructor(position: number, index: number) {
    this.position = position;
    this.index = index;
  }

  replay(value: unknown, parameters: InMemoryLiteral[]): boolean {
    const count = rowCountValue(value);
    if (count === undefined) {
      return this.index === -1;
    }
    if (this.index === -1) {
      return false;
    }
    parameters[this.index] = count;
    return true;
  }
}

/** A read of a parameter's value as a value hole ({@link parameterHole}). */
export class HoleRead implements ParameterRead {
  readonly position: number;
  readonly #literals: ParameterLiterals | null;
  readonly #type: QueryLogicalType | null | undefined;
  /** The type of the hole; `undefined` for a value that does not plan. */
  readonly #hole: InMemoryValueType | null | undefined;
  /** The index of the execution parameter, or -1 for a value that does not plan. */
  readonly #index: number;

  constructor(
    position: number,
    literals: ParameterLiterals | null,
    type: QueryLogicalType | null | undefined,
    hole: ParameterHole | undefined,
    index: number,
  ) {
    this.position = position;
    this.#literals = literals;
    this.#type = type;
    this.#hole = hole?.hole;
    this.#index = index;
  }

  /** Whether the planning types the hole from the execution's value: a hole without a type. */
  get typedFromValue(): boolean {
    return this.#hole === null;
  }

  replay(value: unknown, parameters: InMemoryLiteral[]): boolean {
    const hole = parameterHole(this.#literals, this.#type, value);
    // The hole types are shared objects, so equal types are one object.
    if (hole?.hole !== this.#hole) {
      return false;
    }
    if (hole !== undefined) {
      parameters[this.#index] = hole.value;
    }
    return true;
  }
}

/** A read of whether the statement holds a parameter's value as string or boolean text. */
export class TextRead implements ParameterRead {
  readonly position: number;
  readonly #literals: ParameterLiterals | null;
  readonly text: boolean;

  constructor(position: number, literals: ParameterLiterals | null, text: boolean) {
    this.position = position;
    this.#literals = literals;
    this.text = text;
  }

  replay(value: unknown): boolean {
    return isTextLiteral(this.#literals, value) === this.text;
  }
}

/** Whether the statement holds `value` of a parameter with `literals` as a string or a boolean literal. */
export function isTextLiteral(literals: ParameterLiterals | null, value: unknown): boolean {
  const literal = literals?.literal(value);
  return literal !== undefined && !('number' in literal);
}

/**
 * The reads of the parameter values of one planning, in the order the
 * planner made them. A planning of the same statement under the same
 * settings whose values the reads read the same way gives the same plan, so
 * {@link replay} gives the execution parameters of such a planning without
 * planning. The reads hold no statement record and no value.
 */
export class ParameterReads {
  readonly #reads: readonly ParameterRead[];
  /** The number of execution parameters. */
  readonly count: number;

  constructor(reads: readonly ParameterRead[], count: number) {
    this.#reads = reads;
    this.count = count;
  }

  /**
   * The positions of the statement parameters whose value holes the planning
   * types from the execution's value ({@link HoleRead.typedFromValue}), in
   * the order the planner read them.
   */
  valueTypedPositions(): number[] {
    return this.#reads.flatMap((read) =>
      read instanceof HoleRead && read.typedFromValue ? [read.position] : [],
    );
  }

  /**
   * The execution parameters that a planning with the statement parameter
   * values `values` runs with, or `null` when a read reads a value in another
   * way than the reads' planning did.
   */
  replay(values: readonly unknown[]): InMemoryLiteral[] | null {
    const parameters = new Array<InMemoryLiteral>(this.count);
    for (const read of this.#reads) {
      if (!read.replay(values[read.position], parameters)) {
        return null;
      }
    }
    return parameters;
  }
}

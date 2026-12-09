import { isNumberText } from '@noemata/sql/compile/literal_slots.ts';
import type { ParameterLiteral, ParameterLiterals } from '@noemata/sql/engine/statement_reader.ts';

/** The literal a ClickHouse placeholder value binds as, by the kind of literal. */
export type ClickHouseLiteralValue =
  { identifier: string } | { string: string } | { number: string } | { bool: boolean };

/**
 * The literal that `value` binds as for a ClickHouse placeholder of
 * `typeName`, or `undefined` for a structural type or a value the type does
 * not admit. The driver writes this literal into the statement text it
 * executes, so the database types the value as the literal and not as
 * `typeName`. A number or a bigint of a float type binds as float text
 * (`2.0`, `0.5`, `1e+21`), which the database types as `Float64` whatever
 * the value is. A number or a bigint of an integer or decimal type binds as
 * integer or decimal text, which the database types by the value's
 * magnitude. Number text binds as written. The engine's reading of a
 * parameter follows the same rule (`ClickHouseParameterLiterals`).
 */
export function clickhouseLiteralValue(
  typeName: string,
  value: unknown,
): ClickHouseLiteralValue | undefined {
  const type = typeName.toLowerCase();
  if (type === 'identifier') {
    return typeof value === 'string' ? { identifier: value } : undefined;
  }
  if (
    type === 'string' ||
    type.startsWith('fixedstring') ||
    type === 'date' ||
    type.startsWith('date32') ||
    type.startsWith('datetime')
  ) {
    return typeof value === 'string' ? { string: value } : undefined;
  }
  if (
    type.startsWith('int') ||
    type.startsWith('uint') ||
    type.startsWith('float') ||
    type.startsWith('decimal')
  ) {
    if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'bigint') {
      return { number: type.startsWith('float') ? floatText(value) : String(value) };
    }
    // Preserve the number text of literal query slots.
    return typeof value === 'string' && isNumberText(value) ? { number: value } : undefined;
  }
  if (type === 'bool' || type === 'boolean') {
    return typeof value === 'boolean' ? { bool: value } : undefined;
  }
  return undefined;
}

/**
 * The text of the finite number or bigint `value` with a fraction or an
 * exponent, which ClickHouse types as `Float64`: `2.0` for 2, `-0.0` for
 * negative zero, and the text of `String` for any other value.
 */
function floatText(value: number | bigint): string {
  // `String(-0)` is `0`.
  const text = Object.is(value, -0) ? '-0' : String(value);
  return /^-?\d+$/.test(text) ? `${text}.0` : text;
}

/**
 * The literals that the driver writes into the statement text for the values
 * of a placeholder of `typeName` (`clickhouseLiteralValue`), which the
 * database types as literals: `{w:Float64}` with the number 2 runs as `2.0`,
 * a `Float64`, and `{n:UInt32}` with the number 3 runs as `3`, a `UInt8`. A
 * value the driver sends as a query parameter of the declared type, and an
 * identifier, has none.
 */
export class ClickHouseParameterLiterals implements ParameterLiterals {
  readonly #typeName: string;

  constructor(typeName: string) {
    this.#typeName = typeName;
  }

  literal(value: unknown): ParameterLiteral | undefined {
    const literal = clickhouseLiteralValue(this.#typeName, value);
    return literal === undefined || 'identifier' in literal ? undefined : literal;
  }
}

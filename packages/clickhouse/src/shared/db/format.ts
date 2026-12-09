import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { clickhouseLiteralValue } from '@noemata/clickhouse-sql/placeholder_literal_value.ts';
import { quoteIdentifier } from '@noemata/clickhouse-sql/text.ts';
import {
  SAFE_IDENTIFIER,
  scanSQL,
  substituteParameters,
  type ScannedSQL,
  type SubstitutedSQL,
} from '@noemata/sql/placeholders.ts';
import type {
  QueryFragment,
  QueryFragmentObject,
  RenderedFragment,
} from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';

/**
 * Inline parameter values that are safe to render as ClickHouse literals
 * (`Identifier`, simple strings, numbers, booleans, dates) and pretty-
 * print the result. The returned `parameters` is the residual: every
 * input parameter whose placeholder uses an unsupported type, an
 * unsafe value, or which is referenced from a position we left intact.
 * Names whose every occurrence was inlined are dropped so the residual
 * is safe to forward to ClickHouse as `query_params` without leaking
 * already-substituted names.
 *
 * Anything we can't faithfully serialize (arrays, maps, tuples, opaque
 * values) keeps its placeholder — the formatter never inlines a value
 * that could change meaning when round-tripped through the SQL parser.
 *
 * The inlined SQL is laid out by the dialect's printer. SQL the parser rejects
 * (a mid-edit fragment, a placeholder deliberately left in) comes back inlined
 * but unformatted rather than throwing.
 */
export function format(query: QueryFragment): QueryFragmentObject {
  const fragment = toFragmentObject(query);
  const inlined = inlineSafeParameters(fragment.sql, fragment.parameters);
  const sql = clickhouseDialect.format(inlined.sql);
  if (inlined.parameters && Object.keys(inlined.parameters).length > 0) {
    return { sql, parameters: inlined.parameters };
  }
  return { sql };
}

/**
 * Both forms of a statement from its placeholders: `executable` is what runs,
 * and `readable` is the same statement with everything substituted, for
 * capture on a span, built when it is read. The placeholders are those a
 * renderer recorded, and a scan of the text when it recorded none.
 *
 * `executable` resolves `{name:Identifier}` placeholders client-side —
 * ClickHouse's `query_params` support `String`/`Int*`/etc. but does not accept
 * `Identifier` in DDL/CTE positions across all server versions — and leaves
 * structural values to the driver. Its `parameters` are the residual, with
 * names consumed by substitution stripped so no orphan `query_param` is sent.
 */
export function bindStatement(query: QueryFragment | RenderedFragment): BoundStatement {
  const { sql, parameters } = toFragmentObject(query);
  const recorded =
    typeof query === 'object' && 'placeholders' in query ? query.placeholders : undefined;
  const scanned: ScannedSQL =
    recorded === undefined ? scanSQL(clickhouseDialect, sql) : { sql, placeholders: recorded };
  const executable = applyResidual(
    parameters,
    substituteParameters(scanned, parameters, formatExecutableLiteral),
  );
  return new BoundStatement(executable, scanned, parameters);
}

/** The two forms of a statement that {@link bindStatement} returns. */
class BoundStatement {
  readonly executable: QueryFragmentObject;
  readonly #scanned: ScannedSQL;
  readonly #parameters: Record<string, unknown> | undefined;

  constructor(
    executable: QueryFragmentObject,
    scanned: ScannedSQL,
    parameters: Record<string, unknown> | undefined,
  ) {
    this.executable = executable;
    this.#scanned = scanned;
    this.#parameters = parameters;
  }

  get readable(): string {
    return substituteParameters(this.#scanned, this.#parameters, formatDisplayLiteral).sql;
  }
}

/**
 * Inline the parameters ClickHouse handles unevenly as `query_params`, leaving
 * the rest to the driver. The returned `parameters` is the residual, safe to
 * forward as `query_params`: a name whose every occurrence was substituted is
 * dropped so no orphan is sent.
 */
export function inlineSafeParameters(
  sql: string,
  parameters: Record<string, unknown> | undefined,
): { sql: string; parameters: Record<string, unknown> | undefined } {
  return applyResidual(
    parameters,
    substituteParameters(scanSQL(clickhouseDialect, sql), parameters, formatExecutableLiteral),
  );
}

/**
 * Narrow a bound parameter map to the residual safe to forward as
 * `query_params`: a name whose every occurrence was substituted is dropped so
 * no orphan is sent.
 */
function applyResidual(
  parameters: Record<string, unknown> | undefined,
  { sql: nextSql, substituted, kept }: SubstitutedSQL,
): { sql: string; parameters: Record<string, unknown> | undefined } {
  if (!parameters || substituted.size === 0) {
    return { sql: nextSql, parameters };
  }
  // A name can occur more than once, and only some occurrences may have been
  // substituted (a structural placeholder left for the driver, a position we
  // declined), so a name still kept somewhere stays a parameter.
  const residual: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parameters)) {
    if (!substituted.has(k) || kept.has(k)) {
      residual[k] = v;
    }
  }
  return {
    sql: nextSql,
    parameters: Object.keys(residual).length > 0 ? residual : undefined,
  };
}

/**
 * The literal syntax for READING: everything {@link formatExecutableLiteral}
 * renders, plus the structural types the execution path deliberately leaves to
 * the driver, so a captured statement can be run as-is elsewhere.
 */
function formatDisplayLiteral(value: unknown, typeName: string): string | null {
  const type = typeName.toLowerCase();
  // `NULL` only where the declared type admits it. Rendering it for any type
  // would emit bare `NULL` into an `Identifier` position (unparseable) and, for
  // a scalar, an `= NULL` the executable statement never contained — the
  // executable path keeps the placeholder, so the two would disagree.
  if (type.startsWith('nullable(')) {
    return value === null ? 'NULL' : formatDisplayLiteral(value, innerTypes(typeName)[0] ?? '');
  }
  if (type.startsWith('array(')) {
    return formatArrayLiteral(value, innerTypes(typeName));
  }
  if (type.startsWith('tuple(')) {
    return formatTupleLiteral(value, innerTypes(typeName));
  }
  if (type.startsWith('map(')) {
    return formatMap(value, innerTypes(typeName));
  }
  return formatExecutableLiteral(value, typeName);
}

/**
 * Render a single parameter value as a ClickHouse SQL literal of `typeName`,
 * or `null` when the value can't be safely inlined.
 *
 * Type names are matched case-insensitively against the prefixes ClickHouse
 * accepts in `query_params` placeholders (see `clickhouseLiteralValue`).
 * Structural types (arrays, tuples, maps) are refused — the driver renders
 * them from `query_params` — so this is the syntax an EXECUTABLE statement
 * may carry.
 */
function formatExecutableLiteral(value: unknown, typeName: string): string | null {
  const literal = clickhouseLiteralValue(typeName, value);
  if (literal === undefined) {
    return null;
  }
  if ('identifier' in literal) {
    // SAFE identifiers (alphanumeric + `_`, optional dotted form) emit
    // bare so the rendered SQL reads naturally. Unsafe ones — leading
    // digit, hyphen, reserved word, embedded quote — are backtick-quoted
    // here rather than left for server-side `{name:Identifier}`
    // substitution, which is unreliable inside `DESCRIBE` wrappers and
    // a few other CTE/DDL positions.
    const name = literal.identifier;
    return SAFE_IDENTIFIER.test(name) ? name : quoteIdentifier(name);
  }
  if ('string' in literal) {
    return escapeStringLiteral(literal.string);
  }
  return 'number' in literal ? literal.number : literal.bool ? 'true' : 'false';
}

/**
 * Split a parameterized type's arguments — `Map(String, UInt64)` →
 * `['String', 'UInt64']` — respecting nesting, so `Array(Tuple(String, Int8))`
 * yields the one argument `Tuple(String, Int8)`.
 */
function innerTypes(typeName: string): string[] {
  const open = typeName.indexOf('(');
  const inner = typeName.slice(open + 1, typeName.lastIndexOf(')'));
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i];
    // A type argument can be a string literal (`DateTime64(3, 'UTC')`,
    // `Enum8('a,b' = 1)`), whose parens and commas are not structural.
    if (quoted) {
      if (char === '\\') {
        i++;
      } else if (char === "'") {
        quoted = false;
      }
      continue;
    }
    if (char === "'") {
      quoted = true;
    } else if (char === '(') {
      depth++;
    } else if (char === ')') {
      depth--;
    } else if (char === ',' && depth === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(inner.slice(start).trim());
  return parts.filter((part) => part.length > 0);
}

/** `Array(T)`: one element type, repeated for every element. */
function formatArrayLiteral(value: unknown, elementTypes: string[]): string | null {
  const [elementType] = elementTypes;
  if (!Array.isArray(value) || elementTypes.length !== 1 || elementType === undefined) {
    return null;
  }
  return joinLiterals(
    value.map((element) => formatDisplayLiteral(element, elementType)),
    '[',
    ']',
  );
}

/**
 * `Tuple(A, B, …)`: one type per position, and the arity must match. A value
 * shorter than the declared type would otherwise render as a narrower tuple —
 * valid SQL that silently is not the value that was bound.
 */
function formatTupleLiteral(value: unknown, elementTypes: string[]): string | null {
  if (!Array.isArray(value) || value.length !== elementTypes.length || elementTypes.length === 0) {
    return null;
  }
  return joinLiterals(
    elementTypes.map((elementType, index) => formatDisplayLiteral(value[index], elementType)),
    '(',
    ')',
  );
}

/**
 * Bracket a rendered element list, or `null` if any element refused — a
 * partially-renderable value keeps its placeholder rather than producing a
 * literal that means something else.
 */
function joinLiterals(literals: Array<string | null>, open: string, close: string): string | null {
  if (literals.some((literal) => literal === null)) {
    return null;
  }
  return `${open}${literals.join(', ')}${close}`;
}

/**
 * Render a `Map(K, V)` value via the `map(k, v, …)` function rather than the
 * `{k: v}` literal form: braces are the placeholder grammar, so a brace-shaped
 * literal invites a re-scan of the inlined SQL to mistake it for a parameter.
 */
function formatMap(value: unknown, types: string[]): string | null {
  const [keyType, valueType] = types;
  if (keyType === undefined || valueType === undefined) {
    return null;
  }
  const entries =
    value instanceof Map
      ? [...value]
      : typeof value === 'object' && value !== null && !Array.isArray(value)
        ? Object.entries(value)
        : null;
  if (entries === null) {
    return null;
  }
  const literals: string[] = [];
  for (const [key, entryValue] of entries) {
    const keyLiteral = formatDisplayLiteral(key, keyType);
    const valueLiteral = formatDisplayLiteral(entryValue, valueType);
    if (keyLiteral === null || valueLiteral === null) {
      return null;
    }
    literals.push(keyLiteral, valueLiteral);
  }
  return `map(${literals.join(', ')})`;
}

/**
 * Escape a JS string for ClickHouse single-quoted string literals.
 * Use the SQL-standard `''` form for embedded quotes and `\\` for
 * backslashes. Other control characters pass
 * through — the parser handles common escapes.
 */
export function escapeStringLiteral(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
}

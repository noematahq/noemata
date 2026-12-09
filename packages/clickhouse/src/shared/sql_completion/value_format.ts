/**
 * Convert a column type to a SQL literal for value autocomplete inserts.
 *
 * `db.values` returns row values via `toString({field:Identifier})` —
 * always a `String` in transit, even when the underlying column is
 * `UInt16` / `Bool` / `Array(String)` / etc. The orchestrator decides
 * whether to surface those values as bare literals (numeric/bool), as
 * single-quoted string literals (with escaping), or not at all
 * (complex containers whose printed form isn't a valid scalar literal).
 */

/**
 * Type-name prefixes whose literals are inserted bare. Comparing
 * `status_code = '200'` against a `UInt16` column is a type error in
 * ClickHouse, so we only quote when the column actually expects a
 * string-like literal.
 */
const UNQUOTED_TYPE_PREFIXES = ['UInt', 'Int', 'Float', 'Decimal', 'Bool'];

/**
 * Type-name prefixes whose `toString(field)` output is a multi-value
 * container (`['a','b']`, `(1,'foo')`, `{'a':1}`). The printed form
 * isn't a SQL literal we can quote into a `=` comparison, so the
 * orchestrator suppresses value suggestions for these columns and
 * lets the user write the predicate themselves.
 */
const COMPLEX_TYPE_PREFIXES = [
  'Array(',
  'Tuple(',
  'Map(',
  'Nested(',
  'AggregateFunction(',
  'SimpleAggregateFunction(',
];

const TYPE_MODIFIER_RE = /^(?:Nullable|LowCardinality)\((.+)\)$/;

function stripTypeModifiers(type: string): string {
  let current = type.trim();
  while (true) {
    const match = TYPE_MODIFIER_RE.exec(current);
    if (!match) {
      return current;
    }
    current = match[1];
  }
}

export function isUnquotedLiteralType(type: string): boolean {
  const base = stripTypeModifiers(type);
  return UNQUOTED_TYPE_PREFIXES.some((prefix) => base.startsWith(prefix));
}

export function isComplexValueType(type: string): boolean {
  const base = stripTypeModifiers(type);
  return COMPLEX_TYPE_PREFIXES.some((prefix) => base.startsWith(prefix));
}

/**
 * Escape a string for inclusion inside a single-quoted ClickHouse
 * literal. CH accepts both `\'` and `''`; we use the SQL-standard
 * doubled-quote convention so the output reads naturally alongside
 * other server-rendered SQL. Backslashes are escaped because CH
 * single-quoted literals honor C-style escape sequences.
 */
export function escapeSingleQuotedLiteral(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/'/g, "''");
}

/**
 * Render a raw value string (the `toString(field)` output) as a
 * ClickHouse SQL literal suitable for direct insertion into a
 * predicate.
 *
 * Unknown / undefined types fall through to the quoted-string path —
 * the safe default. Callers that need to reject unknown types entirely
 * should check {@link isComplexValueType} separately.
 */
export function formatValueLiteral(raw: string, type: string | undefined): string {
  if (type && isUnquotedLiteralType(type)) {
    return raw;
  }
  return `'${escapeSingleQuotedLiteral(raw)}'`;
}

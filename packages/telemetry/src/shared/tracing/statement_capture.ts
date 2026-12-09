/**
 * Policy controlling how the semconv `db.query.text` statement is captured on
 * spans, mirroring the knobs other OTel database instrumentations expose:
 *
 *  - `parameterized` (default) — capture the statement with bound
 *    parameters left as placeholders (`{name:Type}`).
 *  - `full` — inline parameter values into the statement, and capture the
 *    bound values as `noemata.db.parameters`. Most debuggable, but may record
 *    user data; opt-in only.
 *  - `none` — never capture statement text.
 *
 * In every mode the captured text is truncated to {@link max_length}.
 *
 * `mode` governs ALL statement capture, not just `db.query.text`: Noemata's own
 * debug layers (`noemata.db.source_sql` / `semantic_sql` / `executed_sql`) go
 * through {@link captureStatement} and are suppressed under `none` too. Those
 * layers are captured with their values substituted in, so a recorded query can
 * be read and re-run — which is exactly why `none` has to reach them.
 */
type StatementCaptureMode = 'parameterized' | 'full' | 'none';

interface StatementPolicy {
  mode: StatementCaptureMode;
  /** Maximum captured statement length, in characters. */
  max_length: number;
}

export const DEFAULT_STATEMENT_POLICY: StatementPolicy = {
  mode: 'parameterized',
  max_length: 2048,
};

/**
 * Size cap, in characters, on a serialized parameter bag
 * ({@link formatParameters}). Its own limit rather than the statement's
 * {@link StatementPolicy.max_length}: a bag is JSON, so a truncated one is
 * unparseable — it is dropped whole instead of clipped, and the limit is set
 * high enough that only genuinely large payloads (a several-hundred-element
 * `IN` list) hit it.
 */
export const PARAMETERS_MAX_LENGTH = 8_192;

let activePolicy: StatementPolicy = { ...DEFAULT_STATEMENT_POLICY };

/**
 * Install the statement-capture policy. Called once from telemetry init
 * with the resolved `tracing.statement` config. Partial overrides merge
 * onto the defaults.
 */
export function setStatementPolicy(policy?: Partial<StatementPolicy>): void {
  activePolicy = {
    mode: policy?.mode ?? DEFAULT_STATEMENT_POLICY.mode,
    max_length: policy?.max_length ?? DEFAULT_STATEMENT_POLICY.max_length,
  };
}

/** Returns whether the active statement policy captures statement text. */
export function capturesStatements(): boolean {
  return activePolicy.mode !== 'none';
}

/**
 * Format a SQL statement for capture on a span, honoring the active
 * {@link StatementPolicy}. Returns `undefined` when capture is disabled,
 * so callers can spread it straight into a span-attributes object.
 */
export function formatStatement(sql: string, params?: Record<string, unknown>): string | undefined {
  const policy = activePolicy;
  if (policy.mode === 'none') {
    return undefined;
  }
  const text = policy.mode === 'full' && params ? inlineParameters(sql, params) : sql;
  return truncate(text, policy.max_length);
}

/**
 * Size ceiling, in characters, on a value-substituted statement captured as a
 * `noemata.db.*_sql` attribute. Its own limit rather than
 * {@link StatementPolicy.max_length}: those attributes exist to be re-run, and a
 * clipped statement is neither runnable nor parseable, so the budget is
 * generous and overflow falls back to a whole statement rather than truncating.
 */
export const CAPTURED_SQL_MAX_LENGTH = 16_384;

/**
 * Choose what to capture for a `noemata.db.*_sql` attribute, honoring the
 * active {@link StatementPolicy}. Returns `undefined` under `none`, so a caller
 * can skip the attribute entirely.
 *
 * `inlined` is preferred — it is the point of these attributes. But
 * substituting values is unbounded in a way the statement itself is not (a
 * several-thousand-element `IN` list inlines to hundreds of KB, on every
 * execution, retained in the span ring and exported), so past
 * {@link CAPTURED_SQL_MAX_LENGTH} it degrades to `parameterized`: the reader
 * loses the values but keeps a statement that still parses.
 */
export function captureStatement(inlined: string, parameterized: string): string | undefined {
  if (activePolicy.mode === 'none') {
    return undefined;
  }
  return inlined.length <= CAPTURED_SQL_MAX_LENGTH ? inlined : parameterized;
}

/**
 * Serializes bound values or filters as JSON for query reconstruction
 * attributes. Returns `undefined` when capture is disabled, the value is
 * empty, or its serialized form exceeds `maxLength`.
 */
export function captureJSON(
  value: readonly unknown[] | Record<string, unknown> | undefined,
  maxLength: number,
): string | undefined {
  if (activePolicy.mode === 'none' || value === undefined) {
    return undefined;
  }
  if (Array.isArray(value) ? value.length === 0 : Object.keys(value).length === 0) {
    return undefined;
  }
  const serialized = JSON.stringify(value);
  return serialized.length <= maxLength ? serialized : undefined;
}

/**
 * Serialize a bound parameter bag for capture on a span. Gated on the `full`
 * statement policy, the same one that governs literal values in statement text.
 * Returns `undefined` when the bag is empty or its serialized form exceeds
 * {@link PARAMETERS_MAX_LENGTH} — so callers can spread it straight into a
 * span-attributes object.
 */
export function formatParameters(
  parameters: Record<string, unknown> | undefined,
): string | undefined {
  if (activePolicy.mode !== 'full' || !parameters || Object.keys(parameters).length === 0) {
    return undefined;
  }
  const serialized = JSON.stringify(parameters);
  return serialized.length <= PARAMETERS_MAX_LENGTH ? serialized : undefined;
}

/**
 * Extract the semconv `db.operation.name` from a statement (e.g. `SELECT`),
 * skipping leading comments and whitespace. A leading `WITH` is a CTE prelude,
 * not an operation — those statements are `SELECT`s. Returns `undefined` when
 * no keyword can be identified.
 */
export function extractDbOperation(sql: string): string | undefined {
  const stripped = sql.replace(/^\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)+/, '');
  const match = /^([a-zA-Z]+)/.exec(stripped);
  if (!match) {
    return undefined;
  }
  const keyword = match[1].toUpperCase();
  return keyword === 'WITH' ? 'SELECT' : keyword;
}

/**
 * `text` clipped to `max_length`, with the count of dropped characters
 * appended — a reader can tell a value was cut rather than guess at it.
 */
export function truncate(text: string, max_length: number): string {
  if (text.length <= max_length) {
    return text;
  }
  const omitted = text.length - max_length;
  return `${text.slice(0, max_length)}…[+${omitted} chars]`;
}

/** Inline ClickHouse `{name:Type}` placeholders with their values. */
function inlineParameters(sql: string, params: Record<string, unknown>): string {
  return sql.replace(/\{(\w+):[^}]+\}/g, (match, name: string) => {
    if (!(name in params)) {
      return match;
    }
    return formatLiteral(params[name]);
  });
}

function formatLiteral(value: unknown): string {
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'string') {
    return `'${value.replace(/'/g, "''")}'`;
  }
  if (Array.isArray(value)) {
    return `[${value.map(formatLiteral).join(', ')}]`;
  }
  return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
}

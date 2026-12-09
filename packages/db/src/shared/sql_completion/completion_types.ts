/** Completion kinds returned in priority order for a cursor position. */
export type CompletionKind =
  /** SQL structural keywords: SELECT, FROM, WHERE, JOIN, AS, ... */
  | 'keyword'
  /** Scalar / table / window functions (non-aggregate). */
  | 'function'
  /** Aggregate functions: count, sum, avg, ... */
  | 'aggregate'
  /** Physical tables or views (from `DBAutocomplete.tables`). */
  | 'table'
  /** CTEs defined in the enclosing WITH clause(s). */
  | 'cte'
  /** Subquery aliases visible in the enclosing FROM/JOIN. */
  | 'subquery_alias'
  /** Table functions (numbers, generateRandom, url, file, ...). */
  | 'table_function'
  /** Columns of visible tables. */
  | 'column'
  /** Distinct values of a column (after an operator with a column LHS). */
  | 'value'
  /**
   * Comparators, `IN`, `LIKE`, `BETWEEN`, and `IS [NOT] NULL` after a complete
   * left-hand expression. The next token must begin the right-hand operand.
   */
  | 'post_lhs_operator'
  /**
   * Logical connectives `AND` and `OR` after a complete predicate. This kind
   * applies at top-level expression positions, outside `IN` lists.
   */
  | 'post_rhs_operator'
  /** ClickHouse settings (after SETTINGS keyword). */
  | 'setting'
  /** Data type names (after CAST, ::, table column type position). */
  | 'data_type'
  /** Storage engines (after ENGINE = in CREATE TABLE). */
  | 'engine'
  /** Input/output formats (after FORMAT keyword). */
  | 'format'
  /** Databases (before a `.` qualifier, or after USE). */
  | 'database';

/** SQL clause section containing the cursor. `*_value` sections expect a value after an operator. */
export type SQLSection =
  /** Before any keyword, or at start of a statement. */
  | 'top_level'
  /** After WITH, before / inside a CTE definition name. */
  | 'with_def'
  /** In a SELECT list. */
  | 'select_list'
  /** After SELECT DISTINCT, before the first expression. */
  | 'select_distinct'
  /** In FROM / JOIN, expecting a table-like source. */
  | 'from'
  /** Immediately after a FROM/JOIN source, where an alias or next clause goes. */
  | 'from_alias'
  /** In a JOIN ... ON expression. */
  | 'join_on'
  /** In a JOIN ... USING column list. */
  | 'join_using'
  /** In a WHERE expression. */
  | 'where'
  /** In a GROUP BY list. */
  | 'group_by'
  /** In a HAVING expression. */
  | 'having'
  /** In an ORDER BY list. */
  | 'order_by'
  /** In a LIMIT / OFFSET expression. */
  | 'limit'
  /** In a SETTINGS clause, expecting a setting name. */
  | 'settings_name'
  /** In a SETTINGS clause, expecting a setting value (literal). */
  | 'settings_value'
  /** Generic expression position with no specific clause context. */
  | 'expr'
  /** Right-hand side of a comparator/IN/LIKE, expecting a value. */
  | 'expr_value'
  /** After a `.` qualifier, expecting columns of the qualifier. */
  | 'qualified_column'
  /** Inside `CAST(x AS ‸)` — expecting a data type. */
  | 'cast_type'
  /** After an `ENGINE =` clause — expecting an engine name. */
  | 'engine_name'
  /** Inside a window definition `OVER (‸)` — keywords and column lists. */
  | 'window_def'
  /** Cursor inside a string literal — no completion (or value-only). */
  | 'string_literal'
  /** Cursor inside a comment — no completion. */
  | 'comment';

/**
 * A table-like source visible from the cursor position.
 *
 * `outer` means the source comes from an enclosing query scope (correlated
 * subqueries). Inner-scope sources are listed first.
 */
export interface CompletionScopeTable {
  /** Source name as written (a physical table, CTE, or subquery alias). */
  name: string;
  /** Alias the source is referenced by, if different from {@link name}. */
  alias?: string;
  kind: 'table' | 'cte' | 'subquery_alias' | 'table_function';
  /** True if the source comes from an enclosing query scope. */
  outer: boolean;
}

/** Identifiers that the classifier can extract from SQL at the cursor position. */
export interface CompletionScope {
  /** Tables, CTEs, and subquery aliases visible in the enclosing SELECT(s). */
  tables: CompletionScopeTable[];
  /** Plain CTE names declared in any enclosing WITH clause. */
  ctes: string[];
  /** Qualifier text when the cursor follows a `qualifier.` prefix. */
  qualifier?: string;
  /** Left-hand column when the cursor is in a value position such as `col = ‸`. */
  comparisonField?: string;
}

/** Diagnostic information returned with the classification. */
interface CompletionDebug {
  /** The section the cursor sits in (inner-most frame). */
  section: SQLSection;
  /** Paren depth at the cursor (0 = top-level). */
  parenDepth: number;
  /** Token type immediately preceding the cursor (or word), if any. */
  previousTokenType?: string;
  /** Tokenizer failed entirely — classification fell back to permissive defaults. */
  tokenizerFailed: boolean;
}

/** Classification result for a SQL string and cursor offset. */
export interface SQLCompletionContext {
  /** Kinds of suggestions valid at the cursor, in priority order. */
  suggest: CompletionKind[];
  /** Identifier text already typed at the cursor (for prefix filtering). */
  prefix: string;
  /** Source range to replace when applying a suggestion. */
  range: { start: number; end: number };
  /** Tables and qualifiers visible from this position. */
  scope: CompletionScope;
  /** Diagnostic info — primarily for tests and debugging. */
  debug: CompletionDebug;
}

/** Half-open `[start, end)` range in 0-based UTF-16 offsets. */
export interface Range {
  start: number;
  end: number;
}

/** A completion suggestion and the text inserted when it is accepted. */
export interface Suggestion {
  /** Display text. Editors typically bold the matched prefix. */
  label: string;
  /** Text inserted in place of the shared {@link SuggestionResult.range}. */
  insertText: string;
  /** Category — drives the visual identity (icon, color) in the popover. */
  kind: CompletionKind;
  /** Optional right-aligned hint (e.g. column type, function arity). */
  detail?: string;
  /** Caret offset in {@link insertText} after acceptance. Defaults to its length. */
  cursorOffset?: number;
  /** True when the column exists in every table in a multi-table scope. */
  crossTable?: boolean;
}

/** Suggestions and the source range they replace. */
export interface SuggestionResult {
  suggestions: ReadonlyArray<Suggestion>;
  range: Range;
}

/** Input and cursor position passed to a SQL completion suggestion callback. */
export interface SQLCompletionSuggestionRequest {
  /** The SQL fragment under the cursor — typically a WHERE-clause body. */
  input: string;
  /** Cursor offset into {@link input}, 0-based UTF-16. */
  cursor: number;
}

/** Severity of a SQL validation issue. */
type SQLValidationSeverity = 'error' | 'warning';

/** A SQL validation issue with an optional source range. */
export interface SQLValidationError {
  message: string;
  range?: Range;
  severity: SQLValidationSeverity;
}

/** Validation issues returned for one input. */
export interface SQLValidationResult {
  /** Errors / warnings for this input. Empty array means "no issues". */
  errors: ReadonlyArray<SQLValidationError>;
}

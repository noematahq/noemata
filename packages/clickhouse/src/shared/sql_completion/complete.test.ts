import { describe, expect, it } from 'vitest';
import type {
  CompletionKind,
  CompletionScopeTable,
  SQLSection,
} from '@noemata/db/sql_completion/completion_types.ts';
import { parseCursorMarker } from '@noemata/db/sql_completion/cursor_marker.ts';
import { createClickHouseAutocompletionProvider } from './complete.ts';

const provider = createClickHouseAutocompletionProvider();

interface ExpectedScope {
  /** Tables and CTEs expected, by name. Order-independent. */
  tables?: string[];
  /** Aliases that must appear in `scope.tables[*].alias` (order-independent). */
  aliases?: string[];
  /** CTE names declared in any enclosing WITH. */
  ctes?: string[];
  /** Set when the cursor sits after `qualifier.`. */
  qualifier?: string;
  /** Set when the cursor sits in a value position with a column LHS. */
  comparisonField?: string;
}

interface Case {
  /** SQL string containing exactly one `‸` marker for the cursor. */
  sql: string;
  /** Expected ranked completion kinds. */
  suggest: CompletionKind[];
  /** Expected text typed up to the cursor (the prefix). */
  prefix?: string;
  /** Expected section reported by the classifier. */
  section: SQLSection;
  /** Expected scope at the cursor. */
  scope?: ExpectedScope;
}

/**
 * Run a single case through the classifier and assert on shape.
 *
 * Asserting on `section` is intentional — it pins the state-machine
 * behaviour and lets later refactors stay safe.
 */
function runCase(c: Case): void {
  const { sql, position } = parseCursorMarker(c.sql);
  const ctx = provider.classify(sql, position);

  const message = (label: string) =>
    `case ${JSON.stringify(c.sql)}: ${label} (section=${ctx.debug.section}, ` +
    `prev=${ctx.debug.previousTokenType}, paren=${ctx.debug.parenDepth})`;

  expect(ctx.suggest, message('suggest')).toEqual(c.suggest);
  expect(ctx.debug.section, message('section')).toBe(c.section);

  if (c.prefix !== undefined) {
    expect(ctx.prefix, message('prefix')).toBe(c.prefix);
  }

  const scope = c.scope ?? {};
  if (scope.tables !== undefined) {
    const names = ctx.scope.tables.map((t: CompletionScopeTable) => t.name).sort();
    expect(names, message('scope.tables')).toEqual([...scope.tables].sort());
  }
  if (scope.aliases !== undefined) {
    const aliases = ctx.scope.tables
      .map((t: CompletionScopeTable) => t.alias)
      .filter((a): a is string => a !== undefined)
      .sort();
    expect(aliases, message('scope.aliases')).toEqual([...scope.aliases].sort());
  }
  if (scope.ctes !== undefined) {
    expect([...ctx.scope.ctes].sort(), message('scope.ctes')).toEqual([...scope.ctes].sort());
  }
  if (scope.qualifier !== undefined) {
    expect(ctx.scope.qualifier, message('scope.qualifier')).toBe(scope.qualifier);
  }
  if (scope.comparisonField !== undefined) {
    expect(ctx.scope.comparisonField, message('scope.comparisonField')).toBe(scope.comparisonField);
  }
}

describe('classify — SELECT list', () => {
  const cases: Case[] = [
    {
      sql: '‸',
      suggest: ['keyword'],
      prefix: '',
      section: 'top_level',
    },
    {
      sql: 'SEL‸',
      suggest: ['keyword'],
      prefix: 'SEL',
      section: 'top_level',
    },
    {
      sql: 'SELECT ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
    },
    {
      sql: 'SELECT na‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: 'na',
      section: 'select_list',
    },
    {
      sql: 'SELECT id, na‸me FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: 'na',
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT id, ‸ FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT DISTINCT ‸ FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_distinct',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT count(‸) FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      // Function-arg parens inherit the parent's section.
      section: 'select_list',
      scope: { tables: ['users'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — qualified columns', () => {
  const cases: Case[] = [
    {
      sql: 'SELECT u.‸ FROM users u',
      suggest: ['column'],
      prefix: '',
      section: 'select_list',
      scope: { tables: ['users'], aliases: ['u'], qualifier: 'u' },
    },
    {
      sql: 'SELECT u.na‸ FROM users u',
      suggest: ['column'],
      prefix: 'na',
      section: 'select_list',
      scope: { tables: ['users'], aliases: ['u'], qualifier: 'u' },
    },
    {
      sql: 'SELECT * FROM users u JOIN orders o ON u.id = o.‸',
      suggest: ['column'],
      prefix: '',
      section: 'expr_value',
      scope: {
        tables: ['users', 'orders'],
        aliases: ['u', 'o'],
        qualifier: 'o',
        comparisonField: 'id',
      },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — FROM and JOIN', () => {
  const cases: Case[] = [
    {
      sql: 'SELECT * FROM ‸',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: '',
      section: 'from',
    },
    {
      sql: 'SELECT * FROM us‸',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: 'us',
      section: 'from',
    },
    {
      // A database qualifier: `system` and `default` are keywords, so the
      // cursor after the dot is a table position, not a qualified column.
      sql: 'SELECT * FROM system.‸',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: '',
      section: 'from',
    },
    {
      sql: 'SELECT * FROM users ‸',
      suggest: ['keyword'],
      prefix: '',
      section: 'from_alias',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT * FROM users JOIN ‸',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: '',
      section: 'from',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT * FROM users u JOIN orders o ON ‸',
      suggest: ['column', 'function', 'keyword'],
      prefix: '',
      section: 'join_on',
      scope: { tables: ['users', 'orders'], aliases: ['u', 'o'] },
    },
    {
      sql: 'SELECT * FROM users u JOIN orders o ON u.id = o.user_id WHERE ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users', 'orders'], aliases: ['u', 'o'] },
    },
    {
      sql: 'SELECT * FROM db.tabl‸',
      suggest: ['column'],
      prefix: 'tabl',
      section: 'from',
      scope: { qualifier: 'db' },
    },
    {
      sql: 'SELECT * FROM a, b, ‸',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: '',
      section: 'from',
      scope: { tables: ['a', 'b'] },
    },
    {
      // Explicit `AS` introduces the alias; the table identity is `users`,
      // the alias is `u`.
      sql: 'SELECT * FROM users AS u WHERE ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users'], aliases: ['u'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — WHERE / HAVING / value positions', () => {
  const cases: Case[] = [
    {
      sql: 'SELECT * FROM users WHERE ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT * FROM users WHERE name = ‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      sql: 'SELECT * FROM users WHERE name LIKE ‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      // `ILIKE` is a keyword, so the cursor is in an expression position and
      // not after a complete identifier.
      sql: 'SELECT * FROM users WHERE name ILIKE ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT * FROM users WHERE name IN (‸)',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      sql: "SELECT * FROM users WHERE name = 'a' AND ‸",
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT * FROM users WHERE name != ‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      sql: 'SELECT * FROM users WHERE name <> ‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      // `IS NULL` doesn't transition to expr_value (NULL isn't a
      // value-trigger), so section stays in WHERE. The whole predicate
      // is complete; only AND / OR are valid next, surfaced as the
      // dedicated `post_rhs_operator` kind.
      sql: 'SELECT * FROM users WHERE name IS NULL ‸',
      suggest: ['post_rhs_operator'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT * FROM users WHERE name IS NOT NULL ‸',
      suggest: ['post_rhs_operator'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      // Unary NOT — bool-expression position, not value position.
      sql: 'SELECT * FROM users WHERE NOT ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      // `x NOT IN (‸)` — value position with LHS attribution through NOT.
      sql: 'SELECT * FROM users WHERE name NOT IN (‸)',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      sql: 'SELECT * FROM users WHERE name NOT LIKE ‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      sql: 'SELECT count(*) FROM users GROUP BY ‸',
      suggest: ['column', 'function', 'keyword'],
      prefix: '',
      section: 'group_by',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT count(*) AS c FROM users GROUP BY name HAVING c > ‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'c' },
    },
    {
      sql: 'SELECT * FROM users ORDER BY ‸',
      suggest: ['column', 'function', 'keyword'],
      prefix: '',
      section: 'order_by',
      scope: { tables: ['users'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — post-LHS operator position', () => {
  // After a complete LHS sub-expression in a WHERE/HAVING/expr
  // position, only an operator that takes a RHS is grammatically
  // valid next. The classifier should narrow to
  // `['post_lhs_operator']` so the editor doesn't surface a
  // misleading column/function list (or, worse, the AND/OR set
  // which only applies after a completed predicate).
  const cases: Case[] = [
    {
      // Bare identifier followed by whitespace — classic case.
      sql: 'SELECT * FROM users WHERE name ‸',
      suggest: ['post_lhs_operator'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      // Quoted identifier (DQ_STRING) behaves the same as a bare VAR.
      sql: 'SELECT * FROM users WHERE "name" ‸',
      suggest: ['post_lhs_operator'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      // Closing paren of a sub-expression also marks a completed LHS.
      sql: 'SELECT * FROM users WHERE (a + b) ‸',
      suggest: ['post_lhs_operator'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      // HAVING follows the same rule.
      sql: 'SELECT count(*) AS c FROM users GROUP BY name HAVING c ‸',
      suggest: ['post_lhs_operator'],
      prefix: '',
      section: 'having',
      scope: { tables: ['users'] },
    },
    {
      // Cursor still mid-word — completing an identifier, not picking
      // an operator. Should fall back to the normal WHERE suggestions.
      sql: 'SELECT * FROM users WHERE nam‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: 'nam',
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      // After AND, we're back at the start of a fresh sub-expression
      // — not a post-LHS position. The standard kinds apply.
      sql: "SELECT * FROM users WHERE name = 'a' AND ‸",
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'where',
      scope: { tables: ['users'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — post-RHS operator position', () => {
  // After a completed RHS value in `expr_value` at top-level paren
  // depth, the predicate is complete and only logical connectives
  // (AND/OR) are syntactically valid. Returning the broader
  // `post_lhs_operator` set here would offer comparators like `=`,
  // producing nonsense (`'x' = 'y'` as a stand-alone follow-on).
  const cases: Case[] = [
    {
      // String literal as the value.
      sql: "SELECT * FROM users WHERE name = 'x' ‸",
      suggest: ['post_rhs_operator'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      // Numeric literal.
      sql: 'SELECT * FROM users WHERE id = 42 ‸',
      suggest: ['post_rhs_operator'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'id' },
    },
    {
      // Identifier as the RHS (`col = other_col`).
      sql: 'SELECT * FROM users WHERE id = other ‸',
      suggest: ['post_rhs_operator'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'id' },
    },
    {
      // Inside an `IN (…)` list the next token is `,` or `)`, not
      // a logical connective — heuristic must NOT fire at paren
      // depth > 0. The default expr_value kinds apply.
      sql: 'SELECT * FROM users WHERE id IN (1, 2 ‸)',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'id' },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — CTEs', () => {
  const cases: Case[] = [
    {
      sql: 'WITH ‸',
      // Naming position — return keywords as a safe fallback.
      suggest: ['keyword'],
      prefix: '',
      section: 'with_def',
    },
    {
      sql: 'WITH cte AS (SELECT id FROM users) SELECT * FROM ‸',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: '',
      section: 'from',
      scope: { ctes: ['cte'] },
    },
    {
      sql: 'WITH cte AS (SELECT id FROM users) SELECT ‸ FROM cte',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
      scope: { tables: ['cte'], ctes: ['cte'] },
    },
    {
      sql: 'WITH cte AS (SELECT ‸ FROM users) SELECT * FROM cte',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      sql: 'WITH a AS (SELECT 1), b AS (SELECT 2) SELECT * FROM ‸',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: '',
      section: 'from',
      scope: { ctes: ['a', 'b'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — subqueries (correlated and uncorrelated)', () => {
  const cases: Case[] = [
    {
      // The from-subquery's outer-facing identity IS its alias — no
      // placeholder string like `(subquery)` should leak into scope.
      sql: 'SELECT * FROM (SELECT id FROM users) AS u WHERE u.‸',
      suggest: ['column'],
      prefix: '',
      section: 'where',
      scope: { tables: ['u'], aliases: ['u'], qualifier: 'u' },
    },
    {
      // Unaliased from-subquery: nothing nameable for the outer scope, so
      // it doesn't appear in `tables`. Columns still flow through the
      // editor's column lookup against the inner SELECT.
      sql: 'SELECT * FROM (SELECT id FROM users) WHERE ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'where',
      scope: { tables: [] },
    },
    {
      sql: 'SELECT * FROM users WHERE id IN (SELECT user_id FROM ‸)',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: '',
      section: 'from',
      // Outer scope (users) should also be visible from the correlated subquery.
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT (SELECT name FROM names WHERE id = c.id) FROM cte c WHERE c.id = ‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['cte'], aliases: ['c'], comparisonField: 'id' },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — SETTINGS clause', () => {
  const cases: Case[] = [
    {
      sql: 'SELECT * FROM users SETTINGS ‸',
      suggest: ['setting'],
      prefix: '',
      section: 'settings_name',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT * FROM users SETTINGS max_block_‸',
      suggest: ['setting'],
      prefix: 'max_block_',
      section: 'settings_name',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT * FROM users SETTINGS max_block_size = ‸',
      // Setting values are literals; keyword fallback keeps the menu non-empty.
      suggest: ['keyword'],
      prefix: '',
      section: 'settings_value',
    },
    {
      sql: 'SELECT * FROM users SETTINGS max_block_size = 1000, ‸',
      suggest: ['setting'],
      prefix: '',
      section: 'settings_name',
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — graceful handling of malformed input', () => {
  const cases: Case[] = [
    {
      sql: 'SELECT id FROM users WHERE ((‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      // Deeply nested parens default to expression context.
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      sql: 'SELECT id FROM users)) WHERE ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      // Stray `)`s ignored at root depth.
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      // Cursor inside an unterminated string literal in a value position —
      // the user is typing a value, so suggest values for the column LHS.
      // `prefix` includes the opening `'` to anchor the editor's
      // prefix-vs-label match against quoted value labels.
      sql: "SELECT * FROM users WHERE name = 'unterm‸",
      suggest: ['value'],
      prefix: "'unterm",
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      // A string still open after the cursor does not discard the tokens
      // before it: the select list keeps its scope.
      sql: "SELECT ‸ FROM users WHERE name = 'unterm",
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
      scope: { tables: ['users'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — DDL statements', () => {
  const cases: Case[] = [
    {
      sql: 'CREATE TABLE ‸',
      // After CREATE TABLE we still want keywords (IF NOT EXISTS); a table
      // name doesn't autocomplete (it's a fresh identifier the user types).
      suggest: ['keyword'],
      prefix: '',
      section: 'top_level',
    },
    {
      sql: 'CREATE TABLE IF NOT EXISTS my.‸',
      // The dot triggers qualified completion against `my` (database).
      suggest: ['column'],
      prefix: '',
      section: 'top_level',
      scope: { qualifier: 'my' },
    },
    {
      sql: 'CREATE TABLE foo (a UInt32, b ‸',
      // Inside the column-list parens, the column name slot is followed
      // by a data-type slot — we don't track that distinction in Phase 1
      // and the generic `expr` section deliberately stays broad here
      // (the operator-narrowing rule is restricted to where/having/join_on
      // for this exact reason).
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'expr',
    },
    {
      sql: 'CREATE TABLE foo (a UInt32) ENGINE = ‸',
      suggest: ['engine'],
      prefix: '',
      section: 'engine_name',
    },
    {
      sql: 'INSERT INTO ‸',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: '',
      section: 'from',
    },
    {
      sql: 'INSERT INTO foo VALUES (‸',
      // Inside VALUES parens — value position with no specific column LHS.
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'expr',
    },
    {
      // INSERT column list: `INSERT INTO foo (col, ‸)`. We don't track the
      // column-name-only slot in Phase 1 — broad expression-context kinds.
      // `foo` is in scope so columns of the target table can prefix-filter.
      sql: 'INSERT INTO foo (col, ‸)',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'expr',
      scope: { tables: ['foo'] },
    },
    {
      sql: 'DROP TABLE ‸',
      suggest: ['keyword'],
      prefix: '',
      section: 'top_level',
    },
    {
      sql: 'ALTER TABLE t ADD COLUMN ‸',
      suggest: ['keyword'],
      prefix: '',
      section: 'top_level',
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — multi-statement scripts', () => {
  const cases: Case[] = [
    {
      sql: 'SELECT 1; SELECT ‸',
      // SEMICOLON resets to top-level; next SELECT enters select_list.
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
    },
    {
      sql: 'SELECT 1; ‸',
      // Right after the `;`, we're at the start of a new statement.
      suggest: ['keyword'],
      prefix: '',
      section: 'top_level',
    },
    {
      sql: 'SELECT FROM tb1; SELECT ‸',
      // Previous statement is malformed (no expression after SELECT).
      // SEMICOLON still resets and the next SELECT recovers cleanly.
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
    },
    {
      sql: 'SELECT * FROM users; SELECT * FROM ‸',
      // Each statement has its own scope — second statement should not
      // see `users` from the first.
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: '',
      section: 'from',
      scope: { tables: [] },
    },
    {
      // Pathological prior statement with unbalanced parens. SEMICOLON
      // alone can't unwind the frame stack; slicing past the `;` ensures
      // the second statement classifies from a clean stack.
      sql: 'SELECT ((( FROM x; SELECT * FROM ‸',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: '',
      section: 'from',
      scope: { tables: [] },
    },
    {
      // Semicolons inside string literals or comments don't split
      // statements. The cursor should see `users` from the leading FROM.
      sql: "SELECT * FROM users WHERE name = 'a;b' AND id = ‸",
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'id' },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — comments', () => {
  const cases: Case[] = [
    {
      sql: '-- before\nSELECT ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
    },
    {
      sql: '/* block */ SELECT ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
    },
    {
      sql: 'SELECT id /* hint ‸ */ FROM users',
      // Cursor inside a block comment — suppress.
      suggest: ['keyword'],
      section: 'string_literal',
    },
    {
      sql: 'SELECT id -- comment ‸\nFROM users',
      // Cursor inside a line comment — suppress.
      suggest: ['keyword'],
      section: 'string_literal',
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — UNION / set operations', () => {
  const cases: Case[] = [
    {
      sql: 'SELECT a FROM t1 UNION ALL SELECT ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
    },
    {
      sql: 'SELECT a FROM t1 UNION ‸',
      // After UNION, expecting ALL/DISTINCT keyword or SELECT.
      suggest: ['keyword'],
      prefix: '',
      section: 'top_level',
    },
    {
      sql: 'SELECT a FROM t1 UNION ALL SELECT b FROM ‸',
      // Second SELECT has its own FROM scope — t1 isn't visible.
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: '',
      section: 'from',
      scope: { tables: [] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — CASE expressions', () => {
  const cases: Case[] = [
    {
      sql: 'SELECT CASE WHEN ‸ FROM t',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
      scope: { tables: ['t'] },
    },
    {
      sql: 'SELECT CASE WHEN x THEN ‸ FROM t',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
      scope: { tables: ['t'] },
    },
    {
      sql: 'SELECT CASE WHEN x THEN 1 ELSE ‸ END FROM t',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
      scope: { tables: ['t'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — CAST, BETWEEN, and DISTINCT', () => {
  const cases: Case[] = [
    {
      sql: 'SELECT CAST(x AS ‸) FROM t',
      suggest: ['data_type'],
      prefix: '',
      section: 'cast_type',
      scope: { tables: ['t'] },
    },
    {
      sql: 'SELECT CAST(x AS UInt‸) FROM t',
      suggest: ['data_type'],
      prefix: 'UInt',
      section: 'cast_type',
      scope: { tables: ['t'] },
    },
    {
      sql: 'SELECT * FROM t WHERE x BETWEEN ‸ AND 10',
      // BETWEEN's first operand is a value-position.
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
      scope: { tables: ['t'], comparisonField: 'x' },
    },
    {
      sql: 'SELECT * FROM t WHERE x BETWEEN 1 AND ‸',
      // Second operand also a value-position; AND between BETWEEN
      // operands isn't a logical AND.
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      // Conservatively in WHERE after AND we fall back to where context.
      // Documented limitation: BETWEEN's "AND" looks identical to logical AND.
      section: 'where',
      scope: { tables: ['t'] },
    },
    {
      sql: 'SELECT count(DISTINCT ‸) FROM t',
      // Inside aggregate parens with DISTINCT — expression context.
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'select_list',
      scope: { tables: ['t'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — window functions', () => {
  const cases: Case[] = [
    {
      sql: 'SELECT row_number() OVER (‸) FROM t',
      suggest: ['column', 'keyword', 'function'],
      prefix: '',
      section: 'window_def',
      scope: { tables: ['t'] },
    },
    {
      sql: 'SELECT row_number() OVER (PARTITION BY ‸) FROM t',
      suggest: ['column', 'keyword', 'function'],
      prefix: '',
      section: 'window_def',
      scope: { tables: ['t'] },
    },
    {
      sql: 'SELECT row_number() OVER (ORDER BY ‸) FROM t',
      suggest: ['column', 'keyword', 'function'],
      prefix: '',
      section: 'window_def',
      scope: { tables: ['t'] },
    },
    {
      sql: 'SELECT row_number() OVER (PARTITION BY x ORDER BY ‸) FROM t',
      suggest: ['column', 'keyword', 'function'],
      prefix: '',
      section: 'window_def',
      scope: { tables: ['t'] },
    },
    {
      sql: 'SELECT row_number() OVER (PARTITION BY x ORDER BY y ROWS ‸) FROM t',
      suggest: ['column', 'keyword', 'function'],
      prefix: '',
      section: 'window_def',
      scope: { tables: ['t'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — lambda functions (ClickHouse)', () => {
  const cases: Case[] = [
    {
      sql: 'SELECT arrayMap(x -> ‸, arr) FROM t',
      // RHS of `->` is an expression. Lambda parameters (`x`) aren't
      // tracked as columns in Phase 1; the user's prefix filtering on the
      // returned column suggestions still surfaces `x` if it matches a
      // column on the table.
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: '',
      section: 'expr',
      scope: { tables: ['t'] },
    },
    {
      sql: 'SELECT arrayFilter(x -> x > ‸, [1,2,3])',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '',
      section: 'expr_value',
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — string literals at cursor', () => {
  const cases: Case[] = [
    {
      // Cursor inside a closed string in a value position — surface
      // values matching the in-string prefix. `prefix` includes the
      // opening `'`; the orchestrator strips it before the DB lookup.
      sql: "SELECT * FROM t WHERE n = 'hel‸lo'",
      suggest: ['value'],
      prefix: "'hel",
      section: 'expr_value',
      scope: { tables: ['t'], comparisonField: 'n' },
    },
    {
      // Cursor inside a string in the SELECT list — not a value
      // position; nothing useful to suggest, fall back to keyword stub.
      sql: "SELECT 'a‸b' FROM t",
      suggest: ['keyword'],
      section: 'string_literal',
    },
    {
      // Unterminated string in a value position — user just opened the
      // quote; suggest values with the opening `'` as the prefix.
      sql: "SELECT * FROM t WHERE n = '‸",
      suggest: ['value'],
      prefix: "'",
      section: 'expr_value',
      scope: { tables: ['t'], comparisonField: 'n' },
    },
    {
      sql: "SELECT * FROM t WHERE n = 'a' AND ‸",
      // Past the closed string — completion resumes.
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'where',
      scope: { tables: ['t'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — ClickHouse parameter placeholders', () => {
  const cases: Case[] = [
    {
      // `{name:Type}` ClickHouse parameter; cursor inside should not
      // suggest random columns. Phase 1 falls through to general
      // expression context — acceptable; documented limitation.
      sql: 'SELECT * FROM t WHERE id = {‸}',
      // We don't special-case the brace context, so we get expr_value
      // (after `=`). This is acceptable: the editor's prefix filter
      // surfaces nothing when there's no `{`-aware completion source.
      suggest: ['value', 'column', 'function', 'keyword'],
      section: 'expr_value',
      scope: { tables: ['t'], comparisonField: 'id' },
    },
  ];
  it.each(cases)('$sql', runCase);
});

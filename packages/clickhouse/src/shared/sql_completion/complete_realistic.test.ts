import { describe, expect, it } from 'vitest';
import type {
  CompletionKind,
  CompletionScopeTable,
  SQLSection,
} from '@noemata/db/sql_completion/completion_types.ts';
import { parseCursorMarker } from '@noemata/db/sql_completion/cursor_marker.ts';
import { createClickHouseAutocompletionProvider } from './complete.ts';

/**
 * Realistic, "less valid" user input.
 *
 * Where {@link complete.test.ts} probes the classifier with well-formed SQL,
 * this suite captures the messy intermediate states a real editor sees:
 * half-typed keywords, dangling operators, mid-rename cursors, deleted
 * fragments left behind by an undo, trailing commas, etc.
 *
 * Cases marked `QUIRK` document behaviour that is technically wrong but
 * tolerated today — assertions pin the current output so future fixes
 * surface as deliberate test changes.
 */

const provider = createClickHouseAutocompletionProvider();

interface ExpectedScope {
  tables?: string[];
  aliases?: string[];
  qualifier?: string;
  comparisonField?: string;
}

interface Case {
  sql: string;
  suggest: CompletionKind[];
  prefix?: string;
  section: SQLSection;
  scope?: ExpectedScope;
}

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
  if (scope.qualifier !== undefined) {
    expect(ctx.scope.qualifier, message('scope.qualifier')).toBe(scope.qualifier);
  }
  if (scope.comparisonField !== undefined) {
    expect(ctx.scope.comparisonField, message('scope.comparisonField')).toBe(scope.comparisonField);
  }
}

describe('classify — mid-edit SELECT list', () => {
  const cases: Case[] = [
    {
      // User just typed a comma and a space — cursor in fresh select slot.
      sql: 'SELECT id, ‸ FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      // Trailing comma after the last item (very common while editing).
      sql: 'SELECT id, name,‸ FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      // User inserting a new item at the *start* of the select list.
      sql: 'SELECT ‸, name FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      // Double comma — debris left from a deletion.
      sql: 'SELECT id,, ‸ FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      // Cursor *between* two select items — comma added between existing names.
      sql: 'SELECT id, ‸, name FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      // User backspaced over the column name leaving two halves around the cursor.
      sql: 'SELECT first_na‸_name FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: 'first_na',
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      // Missing comma between two select items — `name` looks like an alias of `id`.
      sql: 'SELECT id name‸ FROM users',
      suggest: ['keyword', 'column', 'function', 'aggregate'],
      prefix: 'name',
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      // Cursor in the *middle* of a keyword — common when arrowing back to edit.
      sql: 'SELECT id FRO‸M users',
      suggest: ['keyword', 'column', 'function', 'aggregate'],
      prefix: 'FRO',
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      // No space between SELECT and FROM — user deleted the select list entirely.
      // QUIRK: classifier stays in select_list with prefix="FROM"; doesn't
      // recognise the keyword without a leading space.
      sql: 'SELECT ‸FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      // Empty select clause — `‸ FROM users` with nothing before the cursor.
      // The next FROM is recognised so `users` is still scoped.
      sql: '‸ FROM users',
      suggest: ['keyword'],
      section: 'top_level',
      scope: { tables: ['users'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — mid-edit WHERE / value position', () => {
  const cases: Case[] = [
    {
      // Dangling `=` with no trailing space — still a value slot.
      sql: 'SELECT * FROM t WHERE x =‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      section: 'expr_value',
      scope: { tables: ['t'], comparisonField: 'x' },
    },
    {
      // Cursor right after `=`, value already typed past it. User is fixing the
      // operator. Classifier still sees value-position based on previous token.
      sql: 'SELECT * FROM t WHERE x =‸ 5',
      suggest: ['value', 'column', 'function', 'keyword'],
      section: 'expr_value',
      scope: { tables: ['t'], comparisonField: 'x' },
    },
    {
      // User pressed enter after AND.
      sql: 'SELECT * FROM users WHERE active AND\n‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      // Common: trailing AND with cursor right at the end (no space).
      // QUIRK: previous-token logic interprets `AND` itself as identifier
      // prefix and stays in expr_value, attaching the field from earlier.
      sql: "SELECT id FROM users WHERE name = 'a' AND‸",
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: 'AND',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      // Cursor mid-AND with more content after — the user is fixing a join key.
      // QUIRK: same as above, AND collapses into expr_value.
      sql: 'SELECT * FROM users WHERE active = true AND‸ created_at > now()',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: 'AND',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'active' },
    },
    {
      // Cursor mid-clause between OR and the next predicate.
      sql: "SELECT * FROM users WHERE id = 1 OR ‸ name = 'x'",
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'where',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      // Gap in IN list — user deleted one item.
      sql: 'SELECT * FROM users WHERE id IN (1, 2, ‸,4)',
      suggest: ['value', 'column', 'function', 'keyword'],
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'id' },
    },
    {
      // Empty WHERE slot with content following.
      sql: 'SELECT id FROM users WHERE ‸ id = 1',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'where',
      scope: { tables: ['users'], comparisonField: 'id' },
    },
    {
      // Multi-line, cursor in WHERE with ORDER BY following.
      sql: 'SELECT id\nFROM users\nWHERE ‸ \nORDER BY id',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'where',
      scope: { tables: ['users'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — mid-edit FROM / JOIN', () => {
  const cases: Case[] = [
    {
      // Cursor at empty FROM slot with WHERE still in place.
      // QUIRK: the column `id` from WHERE gets surfaced as a "table" because
      // scope collection happens before the WHERE keyword is consumed.
      sql: 'SELECT * FROM ‸ WHERE id = 1',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      section: 'from',
      scope: { tables: ['id'] },
    },
    {
      // Same pattern with ORDER BY trailing.
      // QUIRK: `name` (an ORDER-BY column) appears as a table.
      sql: 'SELECT id FROM ‸ ORDER BY name',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      section: 'from',
      scope: { tables: ['name'] },
    },
    {
      // Empty FROM with JOIN already typed — `orders` is rightly scoped.
      sql: 'SELECT * FROM ‸ JOIN orders ON 1=1',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      section: 'from',
      scope: { tables: ['orders'] },
    },
    {
      // User left the JOIN target empty mid-edit — alias slot of users.
      sql: 'SELECT * FROM users JOIN ‸ orders ON 1=1',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      section: 'from',
      scope: { tables: ['users', 'orders'] },
    },
    {
      // Cursor mid-table-name with the table still partially typed.
      sql: 'SELECT id, name FROM use‸rs WHERE active',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: 'use',
      section: 'from',
      scope: { tables: ['users'] },
    },
    {
      // Cursor right before the table name (no leading space).
      sql: 'SELECT id FROM ‸users',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      section: 'from',
      scope: { tables: ['users'] },
    },
    {
      // Doubled FROM keyword from a botched edit.
      sql: 'SELECT id FROM FROM users‸',
      suggest: ['table', 'cte', 'subquery_alias', 'table_function', 'database'],
      prefix: 'users',
      section: 'from',
      scope: { tables: ['users'] },
    },
    {
      // User typed an alias for the join's RHS but not the table yet.
      sql: 'SELECT * FROM users u JOIN orders ‸',
      suggest: ['keyword'],
      section: 'from_alias',
      scope: { tables: ['users', 'orders'], aliases: ['u'] },
    },
    {
      // Empty AS slot with more clauses after.
      sql: 'SELECT * FROM users AS ‸ WHERE active',
      suggest: ['keyword'],
      section: 'from_alias',
      scope: { tables: ['users'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — typos in keywords', () => {
  const cases: Case[] = [
    {
      // Misspelled WHERE — `WHRE` is captured as a table alias of `users`.
      // QUIRK: any non-keyword identifier in the alias slot is accepted.
      sql: 'SELECT * FROM users WHRE ‸',
      suggest: ['keyword'],
      section: 'from_alias',
      scope: { tables: ['users'], aliases: ['WHRE'] },
    },
    {
      // Half-typed ORDER — same trap.
      // QUIRK: `ORDE` is accepted as an alias of `t`.
      sql: 'SELECT * FROM t ORDE‸',
      suggest: ['keyword'],
      prefix: 'ORDE',
      section: 'from_alias',
      scope: { tables: ['t'], aliases: ['ORDE'] },
    },
    {
      // Full ORDER keyword without BY yet — recognised as the keyword (no alias).
      sql: 'SELECT * FROM t ORDER‸',
      suggest: ['keyword'],
      prefix: 'ORDER',
      section: 'from_alias',
      scope: { tables: ['t'], aliases: [] },
    },
    {
      // Half-typed SETTINGS.
      // QUIRK: `SETTI` is accepted as an alias of `users`.
      sql: 'SELECT * FROM users SETTI‸',
      suggest: ['keyword'],
      prefix: 'SETTI',
      section: 'from_alias',
      scope: { tables: ['users'], aliases: ['SETTI'] },
    },
    {
      // Wrong dialect: double-quote string used as value literal (ClickHouse
      // double-quoting is identifier-quoting). User probably copy-pasted from MySQL.
      // QUIRK: lands in generic `expr` and drops `users` from scope.
      sql: 'select * from users where id = "‸',
      suggest: ['column', 'function', 'aggregate', 'keyword', 'table', 'cte'],
      section: 'expr',
      scope: { tables: [] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — half-typed clauses', () => {
  const cases: Case[] = [
    {
      // User typed SELECT twice during an edit — second SELECT keyword survives.
      sql: 'SELECT SELECT ‸ FROM t',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['t'] },
    },
    {
      // ClickHouse `{name:Type}` placeholder, half-typed name.
      // QUIRK: brace context isn't special-cased; classifier reports expr_value.
      sql: 'SELECT * FROM users WHERE id = {us‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: 'us',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'id' },
    },
    {
      // SETTINGS body — name slot.
      sql: 'SELECT * FROM users SETTINGS ‸',
      suggest: ['setting'],
      section: 'settings_name',
      scope: { tables: ['users'] },
    },
    {
      // User typing DESC after ORDER BY.
      sql: 'SELECT id FROM users ORDER BY id D‸',
      suggest: ['column', 'function', 'keyword'],
      prefix: 'D',
      section: 'order_by',
      scope: { tables: ['users'] },
    },
    {
      // LIMIT value slot.
      sql: 'SELECT id FROM users LIMIT ‸',
      suggest: ['keyword'],
      section: 'limit',
      scope: { tables: ['users'] },
    },
    {
      // GROUP BY with cursor before next clause.
      sql: 'SELECT count() FROM t GROUP BY ‸ ORDER BY 1',
      suggest: ['column', 'function', 'keyword'],
      section: 'group_by',
      scope: { tables: ['t'] },
    },
    {
      // Mid-stream HAVING value.
      sql: 'SELECT * FROM users GROUP BY name HAVING count() > ‸ ORDER BY name',
      suggest: ['value', 'column', 'function', 'keyword'],
      section: 'expr_value',
      scope: { tables: ['users'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — leaked context from later clauses', () => {
  const cases: Case[] = [
    {
      // QUIRK: WHERE's `comparisonField=id` leaks back into a select_list cursor.
      // Mostly harmless (the editor's per-kind ranker uses `comparisonField`
      // only in value position), but worth pinning.
      sql: 'SELECT ‸ FROM users WHERE id = 1',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['users'], comparisonField: 'id' },
    },
    {
      // Same leak, lowercase.
      sql: "select id, ‸ from users where name = 'a'",
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['users'], comparisonField: 'name' },
    },
    {
      // Cursor in select_list while a WHERE comparison sits further on.
      sql: 'SELECT id, ‸  FROM users WHERE active = 1',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['users'], comparisonField: 'active' },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — orphaned fragments', () => {
  const cases: Case[] = [
    {
      // User pasted a fragment with no SELECT — bare WHERE.
      sql: 'WHERE id = ‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      section: 'expr_value',
      scope: { tables: [], comparisonField: 'id' },
    },
    {
      // Bare GROUP BY — no FROM scope.
      sql: 'GROUP BY ‸',
      suggest: ['column', 'function', 'keyword'],
      section: 'group_by',
      scope: { tables: [] },
    },
    {
      // Empty select clause, FROM present — captures the table only.
      // Cursor sits INSIDE the literal `1` (hasWordAtCursor=true), so
      // the post-RHS narrowing intentionally doesn't fire — the user
      // could be extending the number. Fall back to the broad
      // expr_value list; the editor's prefix-filter against `1` will
      // surface anything matching that prefix.
      sql: 'SELECT  FROM users WHERE id = 1‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      prefix: '1',
      section: 'expr_value',
      scope: { tables: ['users'], comparisonField: 'id' },
    },
    {
      // Unclosed paren mid-expression — classifier descends into the paren
      // and treats it as still part of the select list.
      sql: 'SELECT (1 + ‸ FROM t',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['t'] },
    },
    {
      // Nested subquery with cursor in inner select list.
      sql: 'SELECT * FROM (SELECT id, ‸ FROM users) t',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['users'] },
    },
    {
      // Unclosed inner subquery — outer table still visible.
      sql: 'SELECT id FROM users WHERE x = (SELECT MAX(y) FROM t WHERE z = ‸',
      suggest: ['value', 'column', 'function', 'keyword'],
      section: 'expr_value',
      scope: { tables: ['t', 'users'], comparisonField: 'z' },
    },
    {
      // Cursor inside an unterminated single-quoted string in a value
      // position — surface value suggestions for the column LHS. The
      // returned `prefix` includes the opening `'` so the editor's
      // prefix-vs-label match lines up against quoted value labels.
      sql: "SELECT * FROM t WHERE name = 'a‸",
      suggest: ['value'],
      prefix: "'a",
      section: 'expr_value',
      scope: { tables: ['t'], comparisonField: 'name' },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — trailing identifier in WHERE expects operator', () => {
  // After `WHERE <col> ‸` the user is almost always about to type an
  // operator (`=`, `!=`, `LIKE`, `IN`, `IS NULL`). The classifier
  // narrows to `post_lhs_operator` so the dropdown surfaces exactly
  // that operator set (not `AND`/`OR` — those come from the dedicated
  // `post_rhs_operator` kind once a predicate is complete).
  const cases: Case[] = [
    {
      sql: 'SELECT * FROM users WHERE IsError ‸',
      suggest: ['post_lhs_operator'],
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      // Qualified reference — penultimate is DOT but the most recent token
      // is still VAR, so the narrowing rule applies.
      sql: 'SELECT * FROM t WHERE a.b ‸',
      suggest: ['post_lhs_operator'],
      section: 'where',
      scope: { tables: ['t'] },
    },
    {
      // Function call — closing `)` also terminates an expression.
      sql: 'SELECT * FROM t WHERE foo() ‸',
      suggest: ['post_lhs_operator'],
      section: 'where',
      scope: { tables: ['t'] },
    },
    {
      // Mid-typing `BETWEEN` after the LHS column. The cursor sits
      // inside the partial keyword `B` (hasWordAtCursor=true) — the
      // narrowing rule defers to the broad list so a user typing a
      // fresh column name (e.g. `Bool_flag`) still sees columns.
      // Prefix-filtering at the editor surface trims to the relevant
      // matches.
      sql: 'SELECT * FROM users WHERE col B‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: 'B',
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      // After a complete predicate, mid-typing the connector. Once the
      // `AND` is consumed, section resets to `where`, prev is `other`
      // (VAR) — back into the post-LHS operator slot.
      sql: 'SELECT * FROM users WHERE col = 1 AND other ‸',
      suggest: ['post_lhs_operator'],
      section: 'where',
      scope: { tables: ['users'] },
    },
    {
      // QUIRK: `table` is a reserved-ish word in CH and reaches the
      // alias/keyword slot, so the classifier never transitions to WHERE
      // — `IsError` gets treated as part of the alias/keyword stream.
      sql: 'SELECT * FROM table WHERE IsError ‸',
      suggest: ['keyword'],
      section: 'from_alias',
    },
    {
      // Partial `IS [NOT] NULL` — after IS only NULL / NOT NULL is valid;
      // narrowing to `keyword` is already correct here (IS token isn't in
      // the post-LHS token set, but the where section's default already
      // overlaps for this case via the keyword option).
      // QUIRK: still returns the broad list because IS isn't recognised
      // as expression-terminal. Future work: special-case IS / NOT.
      sql: 'SELECT * FROM t WHERE col IS ‸',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'where',
      scope: { tables: ['t'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

describe('classify — qualified references mid-edit', () => {
  const cases: Case[] = [
    {
      // Bare qualifier `u.‸` without FROM context.
      sql: 'SELECT u.‸',
      suggest: ['column'],
      section: 'select_list',
      scope: { tables: [], qualifier: 'u' },
    },
    {
      // Cursor on the alias side of an alias.column reference.
      sql: 'SELECT u‸.name FROM users u',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      prefix: 'u',
      section: 'select_list',
      scope: { tables: ['users'], aliases: ['u'] },
    },
    {
      // Empty qualified column in WHERE with more predicates following.
      sql: 'SELECT id FROM users u WHERE u.‸ AND u.active',
      suggest: ['column'],
      section: 'where',
      scope: { tables: ['users'], aliases: ['u'], qualifier: 'u' },
    },
    {
      // Dangling `.` from a deleted alias — no left-hand identifier.
      // QUIRK: classifier doesn't fall into qualifier mode, treats it as
      // a regular select_list slot.
      sql: 'SELECT ‸.name FROM users',
      suggest: ['column', 'function', 'aggregate', 'keyword'],
      section: 'select_list',
      scope: { tables: ['users'] },
    },
  ];
  it.each(cases)('$sql', runCase);
});

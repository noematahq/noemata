import type {
  CompletionScope,
  CompletionScopeTable,
  SQLSection,
} from '@noemata/db/sql_completion/completion_types.ts';
import type { CompletionToken } from './tokens.ts';

/**
 * A SELECT-scope frame in the classifier's stack.
 *
 * Frames are introduced by `(` and popped by `)`. The top-level statement
 * is itself a frame. Frames that look like subqueries (start with SELECT or
 * WITH) get their own table list and CTE list; "plain" paren frames
 * (function args, grouping parens) inherit from the parent for scope
 * purposes but still track their own section so the classifier knows
 * "we're inside an `IN (` value list" vs. "we're inside `count(`".
 */
interface Frame {
  /**
   * `from_subquery`: subquery used as a table in FROM/JOIN. Has its own
   * SELECT scope; the outer SELECT's tables are NOT visible (derived table
   * semantics).
   *
   * `cte_body`: body of a CTE definition. Has its own SELECT scope; the
   * outer SELECT's tables are NOT visible (CTE definitions are sealed).
   *
   * `expr_subquery`: scalar / IN / EXISTS subquery in an expression
   * position. Sees the outer scope (correlated subqueries).
   *
   * `paren`: just grouping parens or function-call parens. Inherits the
   * outer scope and (usually) the outer section.
   *
   * `root`: implicit top-level frame.
   */
  kind: 'root' | 'from_subquery' | 'cte_body' | 'expr_subquery' | 'paren' | 'cast' | 'window';
  /** Current section the cursor would be in if it sat at the end of this frame. */
  section: SQLSection;
  /** Tables added by FROM/JOIN at this frame's depth. */
  tables: CompletionScopeTable[];
  /** CTE names declared by WITH at this frame's depth. */
  ctes: string[];
  /**
   * State for parsing FROM/JOIN sources:
   *  - 'none': not currently expecting a source
   *  - 'expecting_source': just saw FROM/JOIN, awaiting a table identifier or `(`
   *  - 'awaiting_alias': just consumed a source, optional alias may follow
   *  - 'awaiting_subquery_alias': subquery's `)` just closed at this depth,
   *    optional alias may follow at the parent's depth
   */
  sourceState: 'none' | 'expecting_source' | 'awaiting_alias' | 'awaiting_subquery_alias';
  /** The most recent source name pushed to {@link tables}, awaiting an alias. */
  pendingSource: CompletionScopeTable | null;
  /**
   * State for parsing CTE definitions:
   *  - 'none': not currently parsing a CTE list
   *  - 'expecting_name': just saw WITH or `,` after a CTE, awaiting name
   *  - 'awaiting_as': consumed the CTE name, awaiting AS
   *  - 'awaiting_body': consumed AS, awaiting `(`
   */
  cteState: 'none' | 'expecting_name' | 'awaiting_as' | 'awaiting_body';
  /** Pending CTE name (added to {@link ctes} once `AS` is seen). */
  pendingCTE: string | null;
  /**
   * Most recent identifier that became the LHS of a comparison / IN / LIKE.
   * Read into {@link CompletionScope.comparisonField} when the cursor sits in
   * a value position so the editor can call `DBViewMetadata.values`.
   */
  comparisonField: string | null;
}

/**
 * The position-dependent state captured at the cursor offset.
 *
 * Snapshotted by the classifier when token processing first crosses the
 * cursor; subsequent token processing continues but only mutates already-
 * captured frames (the stack snapshot retains object identity).
 */
export interface ClassifyResult {
  section: SQLSection;
  parenDepth: number;
  previousTokenType: string | undefined;
  /** Token two positions before the cursor — for `qualifier.` detection. */
  penultimateTokenType: string | undefined;
  scope: CompletionScope;
  tokenizerFailed: boolean;
}

/**
 * Classify the section + scope at a cursor offset, given the token stream.
 *
 * `logicalCursor` is the offset at which to capture state. It should equal
 * the cursor position when the cursor is NOT inside a word, or the start of
 * the word when it is (so the word-being-typed doesn't affect the section).
 */
export function classify(
  tokens: readonly CompletionToken[],
  logicalCursor: number,
): ClassifyResult {
  const rootFrame: Frame = makeFrame('root');
  const stack: Frame[] = [rootFrame];

  let snapshot: Snapshot | null = null;
  let prevToken: CompletionToken | undefined;
  let penultToken: CompletionToken | undefined;

  for (const token of tokens) {
    if (snapshot === null && token.start >= logicalCursor) {
      snapshot = takeSnapshot(stack, prevToken, penultToken);
    }
    processToken(stack, token, prevToken, penultToken);
    penultToken = prevToken;
    prevToken = token;
  }
  if (snapshot === null) {
    snapshot = takeSnapshot(stack, prevToken, penultToken);
  }

  const scope = collectScope(snapshot.stack, snapshot);

  return {
    section: snapshot.section,
    parenDepth: snapshot.stack.length - 1,
    previousTokenType: snapshot.previousTokenType,
    penultimateTokenType: snapshot.penultimateTokenType,
    scope,
    tokenizerFailed: false,
  };
}

/**
 * State captured at the cursor crossing.
 *
 * The `stack` is a shallow copy of frame references — frames continue to
 * mutate post-cursor so they accumulate `tables`/`ctes` from later tokens
 * (e.g. `SELECT ‸ FROM users` still sees `users`), but `section` and
 * `comparisonField` are frozen here by value.
 */
interface Snapshot {
  stack: Frame[];
  section: SQLSection;
  comparisonField: string | null;
  previousTokenType: string | undefined;
  penultimateTokenType: string | undefined;
  penultimateTokenText: string | undefined;
}

function takeSnapshot(
  stack: readonly Frame[],
  prev: CompletionToken | undefined,
  penult: CompletionToken | undefined,
): Snapshot {
  const top = stack[stack.length - 1];
  return {
    stack: stack.slice(),
    section: top.section,
    comparisonField: top.comparisonField,
    previousTokenType: prev?.type,
    penultimateTokenType: penult?.type,
    penultimateTokenText: penult?.text,
  };
}

const FRAME_DEFAULT_SECTION: Record<Frame['kind'], SQLSection> = {
  root: 'top_level',
  cte_body: 'top_level',
  from_subquery: 'top_level',
  expr_subquery: 'expr_value',
  cast: 'expr',
  window: 'window_def',
  paren: 'expr',
};

function makeFrame(kind: Frame['kind'], overrideSection?: SQLSection): Frame {
  return {
    kind,
    section: overrideSection ?? FRAME_DEFAULT_SECTION[kind],
    tables: [],
    ctes: [],
    sourceState: 'none',
    pendingSource: null,
    cteState: 'none',
    pendingCTE: null,
    comparisonField: null,
  };
}

/**
 * Reset frame state at a statement boundary (SEMICOLON, UNION).
 * `clearCTEs` is true at statement separators (`;`) where CTE bindings
 * shouldn't carry across; false for set ops (`UNION ALL`) where each side
 * is a fresh SELECT but at the same WITH-clause scope.
 */
function resetStatementState(frame: Frame, options: { clearCTEs: boolean }): void {
  frame.section = 'top_level';
  frame.sourceState = 'none';
  frame.pendingSource = null;
  frame.comparisonField = null;
  frame.tables.length = 0;
  if (options.clearCTEs) {
    frame.cteState = 'none';
    frame.pendingCTE = null;
    frame.ctes.length = 0;
  }
}

const COMPARISON_OP_TYPES = new Set(['EQ', 'NEQ', 'NE', 'LT', 'GT', 'LTE', 'GTE', 'LE', 'GE']);

const VALUE_TRIGGER_TYPES = new Set([...COMPARISON_OP_TYPES, 'LIKE', 'IN', 'BETWEEN']);

const LOGICAL_OP_TYPES = new Set(['AND', 'OR']);

const JOIN_INTRO_TYPES = new Set([
  'JOIN',
  'INNER',
  'LEFT',
  'RIGHT',
  'FULL',
  'OUTER',
  'CROSS',
  'ASOF',
  'ANY',
  'ALL',
]);

/**
 * Process one token, updating the top frame's section state and (for
 * FROM/JOIN/WITH) the table/CTE accumulators.
 *
 * Tokens that don't change the classifier-relevant state (comments, most
 * literals) fall through to the default branches that simply leave state as
 * is.
 */
function processToken(
  stack: Frame[],
  token: CompletionToken,
  prev: CompletionToken | undefined,
  prevPrev: CompletionToken | undefined,
): void {
  const frame = stack[stack.length - 1];

  if (token.type === 'L_PAREN') {
    handleLParen(stack, prev);
    return;
  }

  if (token.type === 'R_PAREN') {
    handleRParen(stack);
    return;
  }

  // CTE definition: WITH name AS (body), more
  if (frame.cteState !== 'none') {
    if (advanceCTE(frame, token)) {
      return;
    }
  }

  // FROM/JOIN source tracking
  if (frame.sourceState !== 'none') {
    if (advanceSource(frame, token, prev)) {
      return;
    }
  }

  // Section-changing keywords
  switch (token.type) {
    case 'SEMICOLON':
      resetStatementState(frame, { clearCTEs: true });
      return;
    case 'WITH':
      frame.section = 'with_def';
      frame.cteState = 'expecting_name';
      return;
    case 'SELECT':
      frame.section = 'select_list';
      return;
    case 'INSERT':
      frame.section = 'top_level';
      return;
    case 'INTO':
      frame.section = 'from';
      frame.sourceState = 'expecting_source';
      return;
    case 'CREATE':
    case 'DROP':
    case 'ALTER':
    case 'TRUNCATE':
      frame.section = 'top_level';
      return;
    case 'TABLE':
    case 'VIEW':
    case 'DATABASE':
    case 'DICTIONARY':
      // After CREATE/DROP/ALTER the next slot is a fresh identifier the
      // user types — no useful completion. Stay in top_level.
      return;
    case 'DISTINCT':
      // Only the SELECT DISTINCT form (immediately after SELECT) switches
      // section — `count(DISTINCT ‸)` should stay in the enclosing
      // select_list/expr section.
      if (frame.section === 'select_list' && prev?.type === 'SELECT') {
        frame.section = 'select_distinct';
      }
      return;
    case 'FROM':
      frame.section = 'from';
      frame.sourceState = 'expecting_source';
      return;
    case 'JOIN':
      frame.section = 'from';
      frame.sourceState = 'expecting_source';
      return;
    case 'ON':
      frame.section = 'join_on';
      return;
    case 'USING':
      frame.section = 'join_using';
      return;
    case 'WHERE':
    case 'PREWHERE':
      frame.section = 'where';
      return;
    case 'HAVING':
      frame.section = 'having';
      return;
    case 'GROUP':
      frame.section = 'group_by';
      return;
    case 'ORDER':
      // Inside a window definition, ORDER BY introduces an order list
      // (still a column position). Outside, it's the SELECT's ORDER BY.
      frame.section = frame.kind === 'window' ? 'window_def' : 'order_by';
      return;
    case 'PARTITION':
      if (frame.kind === 'window') {
        frame.section = 'window_def';
      }
      return;
    case 'ROWS':
    case 'RANGE':
    case 'GROUPS':
      if (frame.kind === 'window') {
        frame.section = 'window_def';
      }
      return;
    case 'BY':
      // GROUP/ORDER/PARTITION already set the section.
      return;
    case 'LIMIT':
    case 'OFFSET':
      frame.section = 'limit';
      return;
    case 'SETTINGS':
      frame.section = 'settings_name';
      return;
    case 'UNION':
    case 'INTERSECT':
    case 'EXCEPT':
      resetStatementState(frame, { clearCTEs: false });
      return;
    case 'AS':
      // Two roles:
      //   - inside a CAST(...) frame: shift to data-type position
      //   - elsewhere: alias introduction (no section change)
      if (frame.kind === 'cast') {
        frame.section = 'cast_type';
      }
      return;
    case 'CAST':
      // Handled by handleLParen on the following `(` — the new frame's
      // `cast` kind shifts to `cast_type` when AS arrives.
      return;
    default:
      break;
  }

  // Engine name slot: `... ENGINE = ‸` (ENGINE is a VAR token, not a
  // keyword, so we match on text).
  if (token.type === 'EQ' && prev?.type === 'VAR' && prev.text.toLowerCase() === 'engine') {
    frame.section = 'engine_name';
    return;
  }

  // Arrow `->` introduces a lambda body — RHS is an expression. The LHS
  // identifier isn't tracked as a visible column; prefix filtering on the
  // returned column suggestions still surfaces it if it matches a real
  // column name.
  if (token.type === 'ARROW') {
    frame.section = 'expr';
    return;
  }

  // In settings, transitions between name/value
  if (frame.section === 'settings_name' && token.type === 'EQ') {
    frame.section = 'settings_value';
    return;
  }
  if (frame.section === 'settings_value' && token.type === 'COMMA') {
    frame.section = 'settings_name';
    return;
  }

  // Comma at the top level of an expression section just continues the list.
  if (token.type === 'COMMA') {
    if (
      JOIN_INTRO_TYPES.has(prev?.type ?? '') ||
      frame.section === 'from' ||
      frame.section === 'from_alias'
    ) {
      // `FROM a, b` — restart source expectation
      frame.sourceState = 'expecting_source';
      frame.section = 'from';
    }
    return;
  }

  // After a comparator / IN / LIKE we expect a value (literal or column).
  // `NOT` is intentionally NOT a trigger — unary `WHERE NOT ‸` wants a
  // boolean expression, not a value. To still attribute the LHS through
  // `x NOT IN`/`x NOT LIKE`, we look back one token past a NOT.
  if (VALUE_TRIGGER_TYPES.has(token.type)) {
    if (
      frame.section === 'where' ||
      frame.section === 'having' ||
      frame.section === 'join_on' ||
      frame.section === 'expr' ||
      frame.section === 'expr_value'
    ) {
      const lhs =
        prev?.type === 'VAR'
          ? prev
          : prev?.type === 'NOT' && prevPrev?.type === 'VAR'
            ? prevPrev
            : null;
      if (lhs) {
        frame.comparisonField = lhs.text;
      }
      frame.section = 'expr_value';
    }
    return;
  }

  // After AND/OR in a value position, return to expression context. The
  // enclosing section (where/having/join_on) isn't tracked through the
  // value transition; `where` is by far the most common case.
  if (LOGICAL_OP_TYPES.has(token.type)) {
    if (frame.section === 'expr_value') {
      frame.section = 'where';
      frame.comparisonField = null;
    }
    return;
  }
}

function advanceCTE(frame: Frame, token: CompletionToken): boolean {
  switch (frame.cteState) {
    case 'expecting_name':
      if (token.type === 'VAR') {
        frame.pendingCTE = token.text;
        frame.cteState = 'awaiting_as';
        return true;
      }
      // Trivia / commas reset to 'expecting_name'; anything else aborts.
      if (token.type === 'COMMA') {
        return true;
      }
      frame.cteState = 'none';
      return false;
    case 'awaiting_as':
      if (token.type === 'AS') {
        if (frame.pendingCTE) {
          frame.ctes.push(frame.pendingCTE);
        }
        frame.pendingCTE = null;
        frame.cteState = 'awaiting_body';
        return true;
      }
      frame.cteState = 'none';
      return false;
    case 'awaiting_body':
      // Body is introduced by `(` — handled by handleLParen, which pops
      // cteState back to 'expecting_name' after it closes. Anything else
      // here means the SQL is malformed; reset.
      if (token.type !== 'L_PAREN') {
        frame.cteState = 'none';
      }
      return false;
    default:
      return false;
  }
}

function advanceSource(
  frame: Frame,
  token: CompletionToken,
  prev: CompletionToken | undefined,
): boolean {
  if (frame.sourceState === 'expecting_source') {
    if (token.type === 'VAR') {
      // Record the identifier; a following DOT promotes it to `db.table`
      // and we re-push the combined name.
      const pending: CompletionScopeTable = {
        name: token.text,
        kind: guessSourceKind(token.text, frame),
        outer: false,
      };
      frame.tables.push(pending);
      frame.pendingSource = pending;
      frame.sourceState = 'awaiting_alias';
      frame.section = 'from_alias';
      return true;
    }
    // `L_PAREN` here means a subquery source. handleLParen takes over.
    return false;
  }

  if (frame.sourceState === 'awaiting_alias') {
    if (token.type === 'DOT' && prev?.type === 'VAR') {
      // Pending is actually `db`; the next VAR is `db.table`.
      frame.sourceState = 'expecting_source';
      frame.section = 'from';
      const dbName = frame.pendingSource?.name;
      if (dbName) {
        frame.tables.pop();
      }
      frame.pendingSource = dbName
        ? ({ name: dbName + '.', kind: 'table', outer: false } as CompletionScopeTable)
        : null;
      return true;
    }
    if (token.type === 'AS') {
      frame.sourceState = 'awaiting_alias'; // explicit AS, next VAR is alias
      return true;
    }
    if (token.type === 'VAR') {
      // alias
      if (frame.pendingSource) {
        if (frame.pendingSource.name.endsWith('.')) {
          // We had a `db.` qualifier waiting; this VAR is the table name.
          frame.pendingSource.name += token.text;
          frame.tables.push(frame.pendingSource);
          frame.sourceState = 'awaiting_alias';
          frame.section = 'from_alias';
          return true;
        }
        frame.pendingSource.alias = token.text;
      }
      frame.pendingSource = null;
      frame.sourceState = 'none';
      return true;
    }
    // Anything else (COMMA, JOIN, WHERE, etc.) ends the alias slot — let
    // the section dispatch handle it.
    frame.pendingSource = null;
    frame.sourceState = 'none';
    return false;
  }

  if (frame.sourceState === 'awaiting_subquery_alias') {
    if (token.type === 'AS') {
      return true;
    }
    if (token.type === 'VAR') {
      const pending = frame.pendingSource;
      if (pending) {
        // The alias IS the table identity for an unaliased subquery; name
        // mirrors alias so consumers reading `name` see something useful.
        pending.name = token.text;
        pending.alias = token.text;
        frame.tables.push(pending);
      }
      frame.pendingSource = null;
      frame.sourceState = 'none';
      return true;
    }
    // Alias slot closed without an alias — drop the pending entry rather
    // than expose a nameless subquery.
    frame.pendingSource = null;
    frame.sourceState = 'none';
    return false;
  }

  return false;
}

function guessSourceKind(name: string, frame: Frame): CompletionScopeTable['kind'] {
  if (frame.ctes.includes(name)) {
    return 'cte';
  }
  return 'table';
}

function handleLParen(stack: Frame[], prev: CompletionToken | undefined): void {
  const parent = stack[stack.length - 1];

  // CTE body opening: `WITH name AS (` — the paren introduces a subquery
  // for the CTE definition. Body is sealed off from outer scope.
  if (parent.cteState === 'awaiting_body') {
    parent.cteState = 'expecting_name'; // ready for the next `, name AS (...)`
    stack.push(makeFrame('cte_body'));
    return;
  }

  // FROM/JOIN ( ... ) — subquery as a source. The subquery only contributes
  // to the outer scope through its alias; if the user never writes one, we
  // emit nothing here (an unaliased subquery has no name to suggest). The
  // pending entry is held off `frame.tables` until the alias arrives in
  // `advanceSource('awaiting_subquery_alias')`.
  if (parent.sourceState === 'expecting_source') {
    parent.pendingSource = { name: '', kind: 'subquery_alias', outer: false };
    parent.sourceState = 'awaiting_subquery_alias';
    stack.push(makeFrame('from_subquery'));
    return;
  }

  // `IN (` introduces a value list or subquery — inherits the parent's
  // comparison field so values can be looked up against the LHS column.
  if (prev?.type === 'IN') {
    const frame = makeFrame('expr_subquery');
    frame.comparisonField = parent.comparisonField;
    stack.push(frame);
    return;
  }

  if (prev?.type === 'CAST') {
    stack.push(makeFrame('cast'));
    return;
  }

  if (prev?.type === 'OVER') {
    stack.push(makeFrame('window'));
    return;
  }

  // Generic parens — function args, grouping, CREATE TABLE column lists,
  // VALUES tuples. Inherit the parent's section so positions like
  // `WHERE ((‸` stay in WHERE context. Sections that don't accept
  // expressions (`from_alias`, `top_level`) fall back to `expr`.
  stack.push(makeFrame('paren', inheritParenSection(parent.section)));
}

function inheritParenSection(parentSection: SQLSection): SQLSection {
  if (parentSection === 'from_alias' || parentSection === 'top_level') {
    return 'expr';
  }
  return parentSection;
}

function handleRParen(stack: Frame[]): void {
  if (stack.length <= 1) {
    return; // stray; ignore
  }
  stack.pop();
}

function collectScope(stack: readonly Frame[], snapshot: Snapshot): CompletionScope {
  const tables: CompletionScopeTable[] = [];
  const ctes: string[] = [];
  let comparisonField: string | null = snapshot.comparisonField;

  // CTE bodies and FROM-subqueries are sealed: descending through one hides
  // the outer SELECT's FROM tables. Outer CTEs stay visible (an enclosing
  // `WITH a AS (...), b AS (SELECT FROM ‸ ...)` puts `a` in scope for `b`).
  let sealed = false;
  for (let i = stack.length - 1; i >= 0; i--) {
    const frame = stack[i];
    const outer = i < stack.length - 1;
    if (!sealed) {
      for (const t of frame.tables) {
        tables.push({ ...t, outer: outer || t.outer });
      }
    }
    for (const c of frame.ctes) {
      ctes.push(c);
    }
    if (!comparisonField && frame.comparisonField) {
      // Handles `IN (‸` where the cursor frame inherited from a parent.
      comparisonField = frame.comparisonField;
    }
    if (frame.kind === 'cte_body' || frame.kind === 'from_subquery') {
      sealed = true;
    }
  }

  const scope: CompletionScope = { tables, ctes };

  if (
    snapshot.previousTokenType === 'DOT' &&
    snapshot.penultimateTokenType === 'VAR' &&
    snapshot.penultimateTokenText
  ) {
    scope.qualifier = snapshot.penultimateTokenText;
  }

  if (comparisonField) {
    scope.comparisonField = comparisonField;
  }

  return scope;
}

import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import { measureQueryParse } from '@noemata/telemetry';
import { BINARY_OPERATORS } from '../../artifacts/operators.ts';
import type { OperatorEntry } from '../../artifacts/operators.ts';
import { T } from '../../artifacts/tokens.ts';
import { TYPE_NAME_SUFFIXES } from '../../artifacts/type_names.ts';
import type {
  ClickHouseArrayJoinNode,
  ClickHouseCallNode,
  ClickHouseColumnsMatch,
  ClickHouseColumnsTransformer,
  ClickHouseExpression,
  ClickHouseFrameBound,
  ClickHouseGroupBy,
  ClickHouseIdentifier,
  ClickHouseIdentifierPart,
  ClickHouseInterpolation,
  ClickHouseIntoOutfile,
  ClickHouseLimit,
  ClickHouseLimitBound,
  ClickHouseNamedWindow,
  ClickHouseNode,
  ClickHouseOrderByAll,
  ClickHouseQueryExpression,
  ClickHouseQueryParameter,
  ClickHouseRelation,
  ClickHouseRelationModifiers,
  ClickHouseSelect,
  ClickHouseSelectNode,
  ClickHouseSetOperand,
  ClickHouseSetting,
  ClickHouseSort,
  ClickHouseSpan,
  ClickHouseStarMatcher,
  ClickHouseStringNode,
  ClickHouseWindowFrame,
  ClickHouseWindowSpec,
  ClickHouseWithClause,
  ClickHouseWithItem,
  ClickHouseGroupingElement,
} from './ast.ts';
import { kindOf } from './ast.ts';
import { matchPhrase, phraseKey, tokenIsWord, wordKey } from './keyword_match.ts';
import { isSignificant, tokenize } from './lexer.ts';
import type { TokenStream } from './lexer.ts';
import {
  ADDITIVE_PRIORITY,
  BETWEEN_PRIORITY,
  CONDITIONAL_PRIORITY,
  IN_PRIORITY,
  MERGEABLE_FUNCTIONS,
  POSTFIX_PRIORITY,
  UNARY_NEGATE,
  UNARY_NOT,
} from './operators.ts';
import { SQLParseError, type SyntaxTree } from './parse_error.ts';
import { decodeQuotedIdentifier } from './text.ts';

/**
 * Recursive-descent parser for ClickHouse `SELECT` statements and expressions.
 * It consumes all significant tokens and limits nesting depth.
 *
 * @module
 */

/** A keyword-spelled operator, pre-split into words for phrase matching. */
interface KeywordOperator {
  words: string[];
  entry: OperatorEntry;
}

/** Operators spelled as punctuation, by token kind. */
const PUNCT_OPERATORS = new Map<number, OperatorEntry>();
/** Keyword operators bucketed by their first word's letter and length. */
const KEYWORD_OPERATORS = new Map<number, KeywordOperator[]>();

const PUNCT_TOKENS: Readonly<Record<string, number>> = {
  '+': T.Plus,
  '-': T.Minus,
  '*': T.Asterisk,
  '/': T.Slash,
  '%': T.Percent,
  '=': T.Equals,
  '!=': T.NotEquals,
  '<': T.Less,
  '>': T.Greater,
  '<=': T.LessOrEquals,
  '>=': T.GreaterOrEquals,
  '<=>': T.Spaceship,
  '||': T.Concatenation,
  '~': T.Tilde,
  '~*': T.TildeAsterisk,
  '!~': T.NotTilde,
  '!~*': T.NotTildeAsterisk,
  '->': T.Arrow,
  '?': T.QuestionMark,
};

for (const entry of BINARY_OPERATORS) {
  if (entry.keyword) {
    const words = entry.match.split(' ');
    const key = phraseKey(entry.match);
    const bucket = KEYWORD_OPERATORS.get(key);
    if (bucket) {
      bucket.push({ words, entry });
    } else {
      KEYWORD_OPERATORS.set(key, [{ words, entry }]);
    }
  } else {
    const token = PUNCT_TOKENS[entry.match];
    // The lexer maps `==` to `=` and `<>` to `!=`; keep the first entry for each token.
    if (token !== undefined && !PUNCT_OPERATORS.has(token)) {
      PUNCT_OPERATORS.set(token, entry);
    }
  }
}
// Check longer phrases before their prefixes, such as `NOT IN` before `NOT`.
for (const bucket of KEYWORD_OPERATORS.values()) {
  bucket.sort((a, b) => b.words.length - a.words.length);
}

/** Type-name suffix words, pre-split, keyed by uppercase first word, longest first. */
const TYPE_SUFFIX_WORDS = new Map<string, string[][]>(
  Object.entries(TYPE_NAME_SUFFIXES).map(([first, suffixes]) => [
    first,
    [...suffixes].map((suffix) => suffix.split(' ')).sort((a, b) => b.length - a.length),
  ]),
);

/** Units accepted after an `INTERVAL` literal. */
const INTERVAL_UNITS = new Set([
  'NANOSECOND',
  'NANOSECONDS',
  'NS',
  'MICROSECOND',
  'MICROSECONDS',
  'US',
  'MILLISECOND',
  'MILLISECONDS',
  'MS',
  'SECOND',
  'SECONDS',
  'SS',
  'S',
  'MINUTE',
  'MINUTES',
  'MI',
  'N',
  'HOUR',
  'HOURS',
  'HH',
  'H',
  'DAY',
  'DAYS',
  'DD',
  'D',
  'WEEK',
  'WEEKS',
  'WK',
  'WW',
  'MONTH',
  'MONTHS',
  'MM',
  'M',
  'QUARTER',
  'QUARTERS',
  'QQ',
  'Q',
  'YEAR',
  'YEARS',
  'YYYY',
  'YY',
]);

/** Clause keywords that terminate a select list. */
const CLAUSE_WORDS = new Set([
  'FROM',
  'WHERE',
  'PREWHERE',
  'GROUP',
  'HAVING',
  'WINDOW',
  'QUALIFY',
  'ORDER',
  'LIMIT',
  'OFFSET',
  'FETCH',
  'SETTINGS',
  'UNION',
  'INTERSECT',
  'EXCEPT',
  'INTO',
]);

/** Words that continue a statement and cannot be implicit aliases. */
const NOT_AN_ALIAS = new Set([
  ...CLAUSE_WORDS,
  'WITH',
  'ARRAY',
  'JOIN',
  'LEFT',
  'RIGHT',
  'INNER',
  'FULL',
  'CROSS',
  'PASTE',
  'ANY',
  'ALL',
  'ASOF',
  'SEMI',
  'ANTI',
  'GLOBAL',
  'LOCAL',
  'ON',
  'USING',
  'AND',
  'OR',
  'NOT',
  'IN',
  'LIKE',
  'ILIKE',
  'BETWEEN',
  'IS',
  'AS',
  'FINAL',
  'SAMPLE',
  'INTERPOLATE',
  'ELSE',
  'END',
  'THEN',
  'WHEN',
  'FOR',
  'MOD',
  'DIV',
  'AT',
  'REGEXP',
  'FILTER',
  'OVER',
  'IGNORE',
  'RESPECT',
  'DESC',
  'ASC',
  'DESCENDING',
  'ASCENDING',
  'NULLS',
  'COLLATE',
  'PRECEDING',
  'FOLLOWING',
  'ROWS',
  'RANGE',
  'GROUPS',
  'PARTITION',
  'BY',
  'TO',
  'STEP',
  'STALENESS',
  'TIES',
  'APPLY',
  'REPLACE',
  'STRICT',
  'STREAM',
  'NATURAL',
]);

/** Words that cannot begin a `LIMIT` boundary expression. */
const NOT_A_LIMIT_BOUNDARY = new Set([
  ...CLAUSE_WORDS,
  'AS',
  'BY',
  'ALL',
  'WITH',
  'AFTER',
  'UNTIL',
  'FORMAT',
]);

/** Statement keywords that begin something this parser does not model. */
const OPAQUE_STATEMENT_WORDS = new Set([
  'EXPLAIN',
  'INSERT',
  'SHOW',
  'DESCRIBE',
  'DESC',
  'CREATE',
  'ALTER',
  'DROP',
  'SYSTEM',
  'OPTIMIZE',
  'WATCH',
  'KILL',
  'CHECK',
  'EXISTS',
  'SET',
  'USE',
  'VALUES',
]);

/** Operators in the `LIKE` family can include an `ESCAPE` character. */
const LIKE_FUNCTIONS: ReadonlySet<string> = new Set(['like', 'notLike', 'ilike', 'notILike']);

/** Words after `ORDER BY ALL` that would make `ALL` a column rather than the clause. */
const SORT_CONTINUES_AFTER_ALL_NOT: ReadonlySet<string> = new Set(['AS', 'COLLATE']);

/** SQL-standard argument forms ClickHouse desugars: `TRIM(BOTH c FROM s)` is `trimBoth(s, c)`. */
const TRIM_FUNCTIONS: Readonly<Record<string, string>> = {
  BOTH: 'trimBoth',
  LEADING: 'trimLeft',
  TRAILING: 'trimRight',
};

export interface ParseOptions {
  /** Maximum expression and subquery nesting. Default 256. */
  maxDepth?: number;
}

const DEFAULT_MAX_DEPTH = 256;

/**
 * The syntax failure the parser throws to unwind. It is not an `Error`, so
 * throwing it captures no stack trace. The entry points return its fields or
 * throw a {@link SQLParseError} built from them.
 */
class ParseFailure {
  readonly reason: string;
  readonly offset: number;

  constructor(reason: string, offset: number) {
    this.reason = reason;
    this.offset = offset;
  }
}

class Parser {
  private readonly source: string;
  private readonly stream: TokenStream;
  /** Indices into `stream` of the significant tokens, plus the final EndOfStream. */
  private readonly sig: Uint32Array;
  private readonly maxDepth: number;
  private p = 0;
  private depth = 0;
  /**
   * {@link isFromFirstQuery} results by significant-token index. Each nested
   * `(from IN (…))` group would otherwise be parsed again by every enclosing
   * group's trial parse, doubling the work per nesting level.
   */
  private readonly fromFirstQueries = new Map<number, boolean>();

  constructor(source: string, options: ParseOptions) {
    this.source = source;
    this.stream = tokenize(source);
    this.maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;

    let count = 0;
    for (let i = 0; i < this.stream.count; i++) {
      if (isSignificant(this.stream.kinds[i]!)) {
        count++;
      }
    }
    this.sig = new Uint32Array(count);
    let at = 0;
    for (let i = 0; i < this.stream.count; i++) {
      const kind = this.stream.kinds[i]!;
      if (isSignificant(kind)) {
        this.sig[at++] = i;
      }
      if (kind > T.EndOfStream) {
        throw new ParseFailure('unrecognized token', this.stream.starts[i]!);
      }
    }
  }

  // --- token access ---

  private kind(offset = 0): number {
    const index = this.p + offset;
    return index < this.sig.length ? this.stream.kinds[this.sig[index]!]! : T.EndOfStream;
  }

  private start(offset = 0): number {
    const index = this.p + offset;
    return index < this.sig.length ? this.stream.starts[this.sig[index]!]! : this.source.length;
  }

  private end(offset = 0): number {
    const index = this.p + offset;
    return index < this.sig.length ? this.stream.ends[this.sig[index]!]! : this.source.length;
  }

  private prevEnd(): number {
    return this.p > 0 ? this.stream.ends[this.sig[this.p - 1]!]! : 0;
  }

  private text(offset = 0): string {
    return this.source.slice(this.start(offset), this.end(offset));
  }

  private atEnd(): boolean {
    return this.kind() === T.EndOfStream;
  }

  private advance(): void {
    if (this.p < this.sig.length) {
      this.p++;
    }
  }

  private fail(message: string): never {
    throw new ParseFailure(message, this.start());
  }

  private expect(kind: number, what: string): void {
    if (this.kind() !== kind) {
      this.fail(`expected ${what}`);
    }
    this.advance();
  }

  private isWord(word: string, offset = 0): boolean {
    const index = this.p + offset;
    return index < this.sig.length && tokenIsWord(this.source, this.stream, this.sig[index]!, word);
  }

  /** Is the token `offset` ahead a bare word spelling one of `words`? */
  private isAnyWord(words: ReadonlySet<string>, offset = 0): boolean {
    if (this.kind(offset) !== T.BareWord) {
      return false;
    }
    return words.has(this.text(offset).toUpperCase());
  }

  private eatWord(word: string): boolean {
    if (this.isWord(word)) {
      this.advance();
      return true;
    }
    return false;
  }

  private eatPhrase(...words: string[]): boolean {
    const matched = matchPhrase(this.source, this.stream, this.sig, this.p, words);
    if (matched === 0) {
      return false;
    }
    this.p += matched;
    return true;
  }

  private requireWord(word: string): void {
    if (!this.eatWord(word)) {
      this.fail(`expected ${word}`);
    }
  }

  private isName(offset = 0): boolean {
    const kind = this.kind(offset);
    return kind === T.BareWord || kind === T.QuotedIdentifier;
  }

  private enter(): void {
    if (++this.depth > this.maxDepth) {
      this.fail(`nesting deeper than ${this.maxDepth}`);
    }
  }

  private leave(): void {
    this.depth--;
  }

  private spanFrom(start: number): ClickHouseSpan {
    return [start, this.prevEnd()];
  }

  // --- statements ---

  /** A query expression: selects joined by set operators, kept as one flat list. */
  parseQueryExpression(): ClickHouseQueryExpression {
    this.enter();
    const start = this.start();
    const first = this.parseSetOperand();
    const query = this.parseSetOperationTail(first, start);
    this.leave();
    return query;
  }

  /** The set operators that follow `first`, if any. */
  private parseSetOperationTail(
    first: ClickHouseQueryExpression,
    start: number,
  ): ClickHouseQueryExpression {
    const rest: ClickHouseSetOperand[] = [];
    for (;;) {
      let operator: ClickHouseSetOperand['operator'];
      if (!this.isSetOperator()) {
        break;
      }
      if (this.isWord('UNION')) {
        operator = 'union';
      } else if (this.isWord('EXCEPT')) {
        operator = 'except';
      } else {
        operator = 'intersect';
      }
      this.advance();
      let quantifier: ClickHouseSetOperand['quantifier'];
      if (this.eatWord('ALL')) {
        quantifier = 'all';
      } else if (this.eatWord('DISTINCT')) {
        quantifier = 'distinct';
      }
      const query = this.parseSetOperand();
      rest.push(quantifier === undefined ? { operator, query } : { operator, quantifier, query });
    }
    if (rest.length === 0) {
      return first;
    }
    return astNode({ set_operation: { first, rest }, span: this.spanFrom(start) });
  }

  /**
   * One operand of a set operation. Parentheses around a plain select are
   * transparent, as they are to ClickHouse; parentheses around a chain nest it.
   */
  private parseSetOperand(): ClickHouseQueryExpression {
    if (this.kind() === T.OpeningRoundBracket) {
      const start = this.start();
      this.advance();
      if (this.isAnyWord(OPAQUE_STATEMENT_WORDS)) {
        return this.parseOpaqueParenthesized(start);
      }
      const inner = this.parseQueryExpression();
      this.expect(T.ClosingRoundBracket, ')');
      return inner;
    }
    return this.parseSelect();
  }

  /**
   * Consumes a balanced parenthesised region as raw text. The caller consumes
   * the opening parenthesis.
   */
  private parseOpaqueParenthesized(start: number): ClickHouseQueryExpression {
    let depth = 1;
    while (depth > 0) {
      const kind = this.kind();
      if (kind === T.EndOfStream) {
        this.fail('unterminated parenthesis');
      }
      if (
        kind === T.OpeningRoundBracket ||
        kind === T.OpeningSquareBracket ||
        kind === T.OpeningCurlyBrace
      ) {
        depth++;
      } else if (
        kind === T.ClosingRoundBracket ||
        kind === T.ClosingSquareBracket ||
        kind === T.ClosingCurlyBrace
      ) {
        depth--;
      }
      this.advance();
    }
    // The opaque text excludes the parentheses, which the printer restores.
    return astNode({
      raw: { sql: this.source.slice(start + 1, this.prevEnd() - 1).trim() },
      span: this.spanFrom(start),
    });
  }

  private isSelectStart(offset = 0): boolean {
    return (
      this.isWord('SELECT', offset) ||
      this.isWord('WITH', offset) ||
      (this.isWord('FROM', offset) && this.isFromFirstQuery(offset))
    );
  }

  /**
   * Returns whether `FROM` at `offset` starts a FROM-first query. A query needs
   * a table after `FROM`, so `(from + 1)` and `(from.1)` are expressions.
   * ClickHouse 26.9 also reads `from` as a column when a keyword operator
   * follows and the group parses as an expression, as in `(from IN (1))` and
   * `(from IS NULL)`. `(from AND)` selects from a table named `AND`.
   */
  private isFromFirstQuery(offset: number): boolean {
    const next = this.kind(offset + 1);
    if (next === T.OpeningRoundBracket || next === T.QuotedIdentifier) {
      return true;
    }
    if (next !== T.BareWord) {
      return false;
    }
    if (this.peekOperator(offset + 1) === null) {
      return true;
    }
    const index = this.p + offset;
    let query = this.fromFirstQueries.get(index);
    if (query === undefined) {
      query = !this.isExpressionItem(offset);
      this.fromFirstQueries.set(index, query);
    }
    return query;
  }

  /** Returns whether an expression starting `offset` tokens ahead ends at `,` or `)`. */
  private isExpressionItem(offset: number): boolean {
    const { p, depth } = this;
    this.p += offset;
    try {
      this.parseExpressionMaybeAliased();
      return this.kind() === T.Comma || this.kind() === T.ClosingRoundBracket;
    } catch (error) {
      if (error instanceof ParseFailure) {
        return false;
      }
      throw error;
    } finally {
      this.p = p;
      this.depth = depth;
    }
  }

  /** Would a query start here once any leading parentheses are skipped? */
  private isQueryStartPastParens(from = 0): boolean {
    let offset = from;
    while (this.kind(offset) === T.OpeningRoundBracket) {
      offset++;
    }
    return this.isSelectStart(offset);
  }

  /** One `SELECT` with its `WITH` prefix and every ClickHouse clause. */
  private parseSelect(): ClickHouseSelectNode {
    this.enter();
    const start = this.start();
    const select: ClickHouseSelect = { items: [] };

    if (this.isWord('WITH')) {
      this.advance();
      select.with = this.parseWithClause();
    }

    if (this.eatWord('SELECT')) {
      this.parseSelectHead(select);
      if (this.eatWord('FROM')) {
        select.from = this.parseFrom();
      }
    } else if (this.eatWord('FROM')) {
      // ClickHouse's FROM-first form: `FROM t` alone means `SELECT * FROM t`.
      select.from = this.parseFrom();
      if (this.eatWord('SELECT')) {
        this.parseSelectHead(select);
      } else {
        select.items = [astNode({ star: {}, span: [this.start(), this.start()] })];
      }
    } else {
      this.fail('expected SELECT');
    }

    // SETTINGS written after FORMAT attach to the statement, not the select.
    const settings: ClickHouseSetting[] = [];
    const formatSettings: ClickHouseSetting[] = [];

    for (;;) {
      if (this.eatWord('PREWHERE')) {
        select.prewhere = this.parseExpressionMaybeAliased();
        continue;
      }
      if (this.eatWord('WHERE')) {
        select.where = this.parseExpressionMaybeAliased();
        continue;
      }
      if (this.isWord('GROUP') && this.isWord('BY', 1)) {
        this.p += 2;
        select.group_by = this.parseGroupBy(select);
        this.parseGroupModifiers(select);
        continue;
      }
      if (
        this.isWord('WITH') &&
        (this.isWord('TOTALS', 1) || this.isWord('ROLLUP', 1) || this.isWord('CUBE', 1))
      ) {
        this.parseGroupModifiers(select);
        continue;
      }
      if (this.eatWord('HAVING')) {
        select.having = this.parseExpressionMaybeAliased();
        continue;
      }
      if (this.eatWord('QUALIFY')) {
        select.qualify = this.parseExpressionMaybeAliased();
        continue;
      }
      if (this.eatWord('WINDOW')) {
        select.windows = this.parseNamedWindows();
        continue;
      }
      if (this.isWord('ORDER') && this.isWord('BY', 1)) {
        this.p += 2;
        if (this.isOrderByAll()) {
          this.advance();
          select.order_by_all = this.parseOrderByAllModifiers();
        } else {
          select.order_by = this.parseSortList();
        }
        if (this.eatWord('INTERPOLATE')) {
          select.interpolate = this.parseInterpolate();
        }
        continue;
      }
      if (this.isWord('INTO') && this.isWord('OUTFILE', 1)) {
        this.p += 2;
        select.into_outfile = this.parseIntoOutfile();
        continue;
      }
      if (this.eatWord('LIMIT')) {
        this.parseLimit(select);
        continue;
      }
      if (this.eatWord('OFFSET')) {
        if (select.limit !== undefined && !('rows' in select.limit)) {
          this.fail('a LIMIT range takes its offset in the LIMIT head, not an OFFSET clause');
        }
        select.offset = this.parseExpressionMaybeAliased();
        if (!this.eatWord('ROWS')) {
          this.eatWord('ROW');
        }
        if (this.eatWord('FETCH')) {
          this.parseFetch(select);
        }
        continue;
      }
      if (this.eatWord('FETCH')) {
        this.parseFetch(select);
        continue;
      }
      if (this.eatWord('SETTINGS')) {
        const target = select.format !== undefined ? formatSettings : settings;
        target.push(...this.parseSettingsList());
        continue;
      }
      if (this.isFormatClause()) {
        this.advance();
        select.format = { name: this.parseName() };
        continue;
      }
      break;
    }

    if (settings.length > 0) {
      select.settings = settings;
    }
    if (formatSettings.length > 0 && select.format !== undefined) {
      select.format.settings = formatSettings;
    }
    this.leave();
    return astNode({ select, span: this.spanFrom(start) });
  }

  /** Parses `DISTINCT`, `TOP`, and the select-list items after `SELECT`. */
  private parseSelectHead(select: ClickHouseSelect): void {
    if (this.eatWord('DISTINCT')) {
      select.distinct = {};
      if (this.eatWord('ON')) {
        this.expect(T.OpeningRoundBracket, '(');
        select.distinct.on = this.parseExpressionList();
        this.expect(T.ClosingRoundBracket, ')');
      }
    } else {
      this.eatWord('ALL');
    }
    if (this.isWord('TOP') && this.kind(1) === T.Number) {
      this.advance();
      const rows: { count: ClickHouseExpression; with_ties?: boolean } = {
        count: this.parseSubExpression(POSTFIX_PRIORITY),
      };
      if (this.eatPhrase('WITH', 'TIES')) {
        rows.with_ties = true;
      }
      select.limit = { rows };
    }
    select.items = this.parseSelectItems();
  }

  private parseGroupBy(select: ClickHouseSelect): ClickHouseGroupBy {
    if (this.eatWord('ALL')) {
      return { all: {} };
    }
    if (this.isWord('GROUPING') && this.isWord('SETS', 1)) {
      return { grouping_sets: this.parseGroupingSets() };
    }
    if ((this.isWord('ROLLUP') || this.isWord('CUBE')) && this.kind(1) === T.OpeningRoundBracket) {
      // `GROUP BY ROLLUP(a, b)` is `GROUP BY a, b WITH ROLLUP`.
      if (this.isWord('CUBE')) {
        select.with_cube = true;
      } else {
        select.with_rollup = true;
      }
      this.advance();
      this.advance();
      const items = this.parseExpressionList();
      this.expect(T.ClosingRoundBracket, ')');
      return { items };
    }
    return { items: this.parseExpressionList() };
  }

  /** `GROUPING SETS (…)`, from its keywords to its closing parenthesis. */
  private parseGroupingSets(): ClickHouseExpression[][] {
    this.p += 2;
    this.expect(T.OpeningRoundBracket, '(');
    const sets: ClickHouseExpression[][] = [];
    do {
      if (this.kind() === T.OpeningRoundBracket) {
        this.advance();
        sets.push(this.parseExpressionList());
        this.expect(T.ClosingRoundBracket, ')');
      } else {
        // A single-column grouping set may omit its parentheses.
        sets.push([this.parseExpression()]);
      }
    } while (this.kind() === T.Comma && (this.advance(), true));
    this.expect(T.ClosingRoundBracket, ')');
    return sets;
  }

  /** One `GROUP BY` element: `GROUPING SETS (…)`, `ROLLUP(…)`, `CUBE(…)`, or an expression. */
  private parseGroupingElement(): ClickHouseGroupingElement {
    if (this.isWord('GROUPING') && this.isWord('SETS', 1)) {
      return { grouping_sets: this.parseGroupingSets() };
    }
    if ((this.isWord('ROLLUP') || this.isWord('CUBE')) && this.kind(1) === T.OpeningRoundBracket) {
      const cube = this.isWord('CUBE');
      this.advance();
      this.advance();
      const items = this.parseExpressionList();
      this.expect(T.ClosingRoundBracket, ')');
      return cube ? { cube: items } : { rollup: items };
    }
    return { expression: this.parseExpression() };
  }

  private parseGroupModifiers(select: ClickHouseSelect): void {
    for (;;) {
      if (this.eatPhrase('WITH', 'ROLLUP')) {
        select.with_rollup = true;
      } else if (this.eatPhrase('WITH', 'CUBE')) {
        select.with_cube = true;
      } else if (this.eatPhrase('WITH', 'TOTALS')) {
        select.with_totals = true;
      } else {
        break;
      }
    }
  }

  private parseLimit(select: ClickHouseSelect): void {
    // A range stores its offset in the LIMIT head. ClickHouse rejects an
    // OFFSET clause before a range, as in `OFFSET 2 LIMIT 5 AFTER c`.
    const afterOffsetClause = select.offset !== undefined;
    if (this.isLimitRange()) {
      select.limit = this.parseLimitRange(undefined, afterOffsetClause);
      return;
    }
    const first = this.parseExpressionMaybeAliased();
    let bound: ClickHouseLimitBound;
    if (this.kind() === T.Comma) {
      // `LIMIT offset, count`, or `LIMIT offset, count BY …`.
      this.advance();
      const second = this.parseExpressionMaybeAliased();
      if (this.eatWord('BY')) {
        select.limit_by = { count: second, offset: first, by: this.parseLimitByList() };
        return;
      }
      bound = { count: second, offset: first };
    } else if (this.eatWord('BY')) {
      select.limit_by = { count: first, by: this.parseLimitByList() };
      return;
    } else if (!this.isLimitRange() && this.eatWord('OFFSET')) {
      const offset = this.parseExpressionMaybeAliased();
      if (this.eatWord('BY')) {
        // `LIMIT n OFFSET m BY …` is the other spelling of `LIMIT m, n BY …`.
        select.limit_by = { count: first, offset, by: this.parseLimitByList() };
        return;
      }
      bound = { count: first, offset };
    } else {
      bound = { count: first };
    }
    if (this.eatPhrase('WITH', 'TIES')) {
      bound.with_ties = true;
    }
    if (this.isLimitRange()) {
      select.limit = this.parseLimitRange(bound, afterOffsetClause);
      return;
    }
    const { count, offset, with_ties } = bound;
    if (offset !== undefined) {
      select.offset = offset;
    }
    select.limit = { rows: with_ties === true ? { count, with_ties } : { count } };
  }

  /** Recognizes boundary keywords followed by a possible boundary expression. */
  private isLimitRange(): boolean {
    if (!this.isWord('AFTER') && !this.isWord('UNTIL')) {
      return false;
    }
    const kind = this.kind(1);
    if (kind === T.BareWord) {
      return !this.isAnyWord(NOT_A_LIMIT_BOUNDARY, 1);
    }
    return (
      kind !== T.EndOfStream &&
      kind !== T.Semicolon &&
      kind !== T.Comma &&
      kind !== T.ClosingRoundBracket
    );
  }

  /** Parses a boundary range after its optional row count and offset. */
  private parseLimitRange(
    bound: ClickHouseLimitBound | undefined,
    afterOffsetClause: boolean,
  ): ClickHouseLimit {
    if (afterOffsetClause) {
      this.fail('a LIMIT range takes its offset in the LIMIT head, not an OFFSET clause');
    }
    if (this.eatWord('UNTIL')) {
      const end = this.parseExpressionMaybeAliased();
      return { until: bound === undefined ? { end } : { bound, end } };
    }
    this.requireWord('AFTER');
    const after: {
      bound?: ClickHouseLimitBound;
      start: ClickHouseExpression;
      all?: boolean;
      until?: ClickHouseExpression;
    } = {
      ...(bound === undefined ? {} : { bound }),
      start: this.parseExpressionMaybeAliased(),
    };
    if (this.eatWord('ALL')) {
      after.all = true;
    }
    if (this.eatWord('UNTIL')) {
      after.until = this.parseExpressionMaybeAliased();
    }
    return { after };
  }

  /** `LIMIT n BY ALL` takes every output column, the way `ORDER BY ALL` does. */
  private parseLimitByList(): ClickHouseExpression[] | { all: Record<string, never> } {
    if (this.isOrderByAll()) {
      this.advance();
      return { all: {} };
    }
    return this.parseExpressionList();
  }

  /** The `FETCH FIRST n ROWS [ONLY | WITH TIES]` spelling of a limit; `FETCH` is consumed. */
  private parseFetch(select: ClickHouseSelect): void {
    if (!this.eatWord('FIRST')) {
      this.eatWord('NEXT');
    }
    const rows: { count: ClickHouseExpression; with_ties?: boolean } = {
      count: this.parseExpressionMaybeAliased(),
    };
    if (!this.eatWord('ROWS')) {
      this.eatWord('ROW');
    }
    if (!this.eatWord('ONLY') && this.eatPhrase('WITH', 'TIES')) {
      rows.with_ties = true;
    }
    select.limit = { rows };
  }

  private parseWithClause(): ClickHouseWithClause {
    const clause: ClickHouseWithClause = { items: [] };
    if (this.eatWord('RECURSIVE')) {
      clause.recursive = true;
    }
    do {
      clause.items.push(this.parseWithItem());
    } while (
      this.kind() === T.Comma &&
      // A comma before `SELECT` is trailing, not another binding.
      !this.isWord('SELECT', 1) &&
      (this.advance(), true)
    );
    if (this.kind() === T.Comma) {
      this.advance();
    }
    return clause;
  }

  /**
   * `WITH name AS (query)` binds a table; `WITH expression AS name` binds a
   * scalar. The two share their first token and are told apart by what
   * follows the `AS`: reading `WITH URLDomain AS a` as a CTE named `URLDomain`
   * is the mistake this guards against.
   */
  private parseWithItem(): ClickHouseWithItem {
    if (this.isName() && this.isCTEHead()) {
      const name = this.parseName();
      let columns: string[] | undefined;
      if (this.kind() === T.OpeningRoundBracket) {
        this.advance();
        columns = this.parseNameList();
        this.expect(T.ClosingRoundBracket, ')');
      }
      this.requireWord('AS');
      const materialized = this.eatWord('MATERIALIZED');
      this.expect(T.OpeningRoundBracket, '(');
      const query = this.parseQueryExpression();
      this.expect(T.ClosingRoundBracket, ')');
      return {
        cte: {
          name,
          ...(columns !== undefined ? { columns } : {}),
          ...(materialized ? { materialized: true } : {}),
          query,
        },
      };
    }
    const expression = this.parseExpression();
    this.requireWord('AS');
    return { scalar: { expression, alias: this.parseName() } };
  }

  /** Is the cursor on `name [(cols)] AS [MATERIALIZED] (query)`? */
  private isCTEHead(): boolean {
    let offset = 1;
    if (this.kind(offset) === T.OpeningRoundBracket) {
      offset++;
      for (;;) {
        const kind = this.kind(offset);
        if (kind === T.ClosingRoundBracket) {
          offset++;
          break;
        }
        if (kind !== T.BareWord && kind !== T.QuotedIdentifier && kind !== T.Comma) {
          return false;
        }
        offset++;
      }
    }
    if (!this.isWord('AS', offset)) {
      return false;
    }
    offset++;
    if (this.isWord('MATERIALIZED', offset)) {
      offset++;
    }
    return this.kind(offset) === T.OpeningRoundBracket && this.isQueryStartPastParens(offset);
  }

  // --- select items ---

  private parseSelectItems(): ClickHouseExpression[] {
    const items: ClickHouseExpression[] = [];
    do {
      // `SELECT 1, FROM t`: ClickHouse tolerates a trailing comma before the
      // next clause.
      if (this.kind() === T.ClosingRoundBracket || this.atEnd() || this.isSelectListEnd()) {
        break;
      }
      items.push(this.parseExpressionMaybeAliased(true));
    } while (this.kind() === T.Comma && (this.advance(), true));
    if (items.length === 0) {
      this.fail('expected a select expression');
    }
    return items;
  }

  /**
   * Does a clause start here? A keyword that can also name a column — `group`,
   * `settings`, `format`, `except` — only opens its clause when what follows
   * says so.
   */
  private isSelectListEnd(): boolean {
    if (this.kind() !== T.BareWord) {
      return false;
    }
    // `SELECT from, offset FROM t`: a clause word followed by a comma, an
    // operator or a closing parenthesis names a column, as it does to ClickHouse.
    const next = this.kind(1);
    if (
      next === T.Comma ||
      next === T.ClosingRoundBracket ||
      next === T.EndOfStream ||
      next === T.Semicolon ||
      PUNCT_OPERATORS.has(next) ||
      next === T.DoubleColon ||
      next === T.OpeningSquareBracket
    ) {
      return false;
    }
    switch (this.text().toUpperCase()) {
      case 'GROUP':
      case 'ORDER':
        return this.isWord('BY', 1);
      case 'SETTINGS':
        return this.isSettingsListStart();
      case 'FORMAT':
        return this.isFormatClause();
      case 'UNION':
      case 'INTERSECT':
      case 'EXCEPT':
        return this.isSetOperator();
      default:
        return CLAUSE_WORDS.has(this.text().toUpperCase());
    }
  }

  /**
   * `UNION`, `INTERSECT` or `EXCEPT` followed by what a set operand needs. A
   * column called `except` followed by `FROM` is not one.
   */
  private isSetOperator(): boolean {
    if (!this.isWord('UNION') && !this.isWord('INTERSECT') && !this.isWord('EXCEPT')) {
      return false;
    }
    return (
      this.isWord('ALL', 1) ||
      this.isWord('DISTINCT', 1) ||
      this.isWord('SELECT', 1) ||
      this.isWord('WITH', 1) ||
      (this.kind(1) === T.OpeningRoundBracket && this.isQueryStartPastParens(1))
    );
  }

  /** `FORMAT name`, as opposed to `format(…)` the function or `format` the column. */
  private isFormatClause(): boolean {
    if (!this.isWord('FORMAT')) {
      return false;
    }
    if (this.kind(1) === T.QuotedIdentifier) {
      return true;
    }
    return (
      this.kind(1) === T.BareWord &&
      !CLAUSE_WORDS.has(this.text(1).toUpperCase()) &&
      !NOT_AN_ALIAS.has(this.text(1).toUpperCase())
    );
  }

  /**
   * Returns whether the current token can start an implicit alias. `SELECT`
   * cannot alias a table.
   */
  private canStartImplicitAlias(inTablePosition = false): boolean {
    const kind = this.kind();
    if (kind === T.QuotedIdentifier) {
      return true;
    }
    if (kind !== T.BareWord) {
      return false;
    }
    if (this.isFormatClause()) {
      return false;
    }
    const word = this.text().toUpperCase();
    if (inTablePosition && word === 'SELECT') {
      return false;
    }
    if (word === 'FORMAT') {
      // `format(…)` after an expression cannot be an alias either.
      return false;
    }
    return !NOT_AN_ALIAS.has(word);
  }

  /** A bare or quoted name, decoded. */
  private parseName(): string {
    const kind = this.kind();
    if (kind === T.BareWord) {
      const name = this.text();
      this.advance();
      return name;
    }
    if (kind === T.QuotedIdentifier) {
      const name = decodeQuotedIdentifier(this.text());
      this.advance();
      return name;
    }
    return this.fail('expected an identifier');
  }

  private parseNameList(): string[] {
    const names: string[] = [];
    do {
      names.push(this.parseName());
    } while (this.kind() === T.Comma && (this.advance(), true));
    return names;
  }

  // --- relations ---

  private parseFrom(): ClickHouseRelation {
    return this.parseJoinChain(this.parseTableExpression());
  }

  /** Every join, comma join and `ARRAY JOIN` that follows a relation, in order. */
  private parseJoinChain(first: ClickHouseRelation): ClickHouseRelation {
    let left = first;
    const start = left.span?.[0] ?? this.start();
    for (;;) {
      if (this.isArrayJoinStart()) {
        left = this.parseArrayJoin(left, start);
        continue;
      }
      if (this.kind() === T.Comma) {
        this.advance();
        const right = this.parseTableExpression();
        left = astNode({ join: { left, right, kind: 'comma' }, span: this.spanFrom(start) });
        continue;
      }
      const operator = this.tryParseJoinOperator();
      if (operator === undefined) {
        break;
      }
      const right = this.parseTableExpression();
      const join: JoinNodeBody = { left, right, ...operator };
      if (this.eatWord('ON')) {
        join.on = this.parseExpression();
      } else if (this.eatWord('USING')) {
        const parenthesised = this.kind() === T.OpeningRoundBracket;
        if (parenthesised) {
          this.advance();
        }
        join.using = this.parseExpressionList();
        if (parenthesised) {
          this.expect(T.ClosingRoundBracket, ')');
        }
      }
      left = astNode({ join, span: this.spanFrom(start) });
    }
    return left;
  }

  private isArrayJoinStart(): boolean {
    if (this.isWord('ARRAY') && this.isWord('JOIN', 1)) {
      return true;
    }
    return (
      (this.isWord('LEFT') || this.isWord('INNER')) &&
      this.isWord('ARRAY', 1) &&
      this.isWord('JOIN', 2)
    );
  }

  private parseArrayJoin(left: ClickHouseRelation, start: number): ClickHouseArrayJoinNode {
    const outer = this.eatWord('LEFT');
    this.eatWord('INNER');
    this.requireWord('ARRAY');
    this.requireWord('JOIN');
    const items = this.parseExpressionList();
    return astNode({
      array_join: { left, items, ...(outer ? { outer: true } : {}) },
      span: this.spanFrom(start),
    });
  }

  /**
   * ClickHouse's join operator, whose modifiers may precede or follow the
   * direction: `ALL LEFT JOIN` and `LEFT ALL JOIN` are both accepted, as are
   * `GLOBAL` / `LOCAL` and the `SEMI` / `ANTI` / `ASOF` strictnesses.
   * Returns `undefined` when the next tokens are not a join.
   */
  private tryParseJoinOperator(): JoinOperator | undefined {
    const save = this.p;
    const operator: JoinOperator = { kind: 'inner' };
    let direction = false;

    const modifiers = (): void => {
      for (;;) {
        if (this.eatWord('NATURAL')) {
          operator.natural = true;
        } else if (this.eatWord('GLOBAL')) {
          operator.locality = 'global';
        } else if (this.eatWord('LOCAL')) {
          operator.locality = 'local';
        } else if (this.eatWord('ANY')) {
          operator.strictness = 'any';
        } else if (this.eatWord('ALL')) {
          operator.strictness = 'all';
        } else if (this.eatWord('ASOF')) {
          operator.strictness = 'asof';
        } else if (this.eatWord('SEMI')) {
          operator.strictness = 'semi';
        } else if (this.eatWord('ANTI')) {
          operator.strictness = 'anti';
        } else {
          return;
        }
      }
    };

    modifiers();
    for (const [word, kind] of JOIN_DIRECTIONS) {
      if (this.eatWord(word)) {
        operator.kind = kind;
        direction = true;
        break;
      }
    }
    if (direction) {
      this.eatWord('OUTER');
    }
    modifiers();
    this.eatWord('OUTER');

    if (!this.eatWord('JOIN')) {
      this.p = save;
      return undefined;
    }
    if (!direction && (operator.strictness === 'semi' || operator.strictness === 'anti')) {
      // ClickHouse reads a bare `SEMI JOIN` as `SEMI LEFT JOIN`.
      operator.kind = 'left';
    }
    return operator;
  }

  private parseTableExpression(): ClickHouseRelation {
    return this.parseTableReference(false);
  }

  /**
   * One table expression of a `FROM` clause. A `reference` holds no alias
   * and no parenthesised join group: a name, a table function, or a
   * parenthesised query, with `FINAL` and `SAMPLE`.
   */
  private parseTableReference(reference: boolean): ClickHouseRelation {
    const start = this.start();
    let relation: ClickHouseRelation;

    if (this.kind() === T.OpeningRoundBracket) {
      this.advance();
      if (this.isAnyWord(OPAQUE_STATEMENT_WORDS)) {
        const query = this.parseOpaqueParenthesized(start);
        relation = astNode({ derived: { query }, span: this.spanFrom(start) });
      } else if (this.isQueryStartPastParens()) {
        const query = this.parseQueryExpression();
        this.expect(T.ClosingRoundBracket, ')');
        relation = astNode({ derived: { query }, span: this.spanFrom(start) });
      } else if (reference) {
        return this.fail('a table reference holds no join');
      } else {
        // A parenthesised join group, which ClickHouse reads as `SELECT *`
        // over the joined relations.
        const from = this.parseFrom();
        this.expect(T.ClosingRoundBracket, ')');
        const span = this.spanFrom(start);
        const items: ClickHouseExpression[] = [astNode({ star: {}, span: [start + 1, start + 1] })];
        relation = astNode({
          derived: { query: astNode({ select: { items, from }, span }) },
          span,
        });
      }
    } else if (this.kind() === T.OpeningCurlyBrace) {
      // `FROM {db:Identifier}.tbl` — a query parameter naming the table.
      const name = this.parseIdentifierStartingWithParam(start);
      relation = astNode({ table: { name }, span: this.spanFrom(start) });
    } else if (this.isName() && this.kind(1) === T.OpeningRoundBracket) {
      const name = this.parseName();
      this.advance();
      const args = this.kind() === T.ClosingRoundBracket ? [] : this.parseFunctionArguments();
      this.expect(T.ClosingRoundBracket, ')');
      relation = astNode({ table_function: { name, args }, span: this.spanFrom(start) });
    } else {
      const name = this.parseIdentifier();
      relation = astNode({ table: { name }, span: this.spanFrom(start) });
    }

    // Alias, then FINAL, then SAMPLE — the order ClickHouse accepts.
    const modifiers: ClickHouseRelationModifiers = {};
    const aliased = this.isWord('AS') || this.canStartImplicitAlias(true);
    if (aliased && reference) {
      return this.fail('a table reference holds no alias');
    }
    if (aliased) {
      this.eatWord('AS');
      modifiers.alias = this.parseName();
    }
    if (modifiers.alias !== undefined && this.isAliasColumnList()) {
      this.advance();
      modifiers.columns = this.parseNameList();
      this.expect(T.ClosingRoundBracket, ')');
    }
    if (this.eatWord('FINAL')) {
      modifiers.final = true;
    }
    if (this.eatWord('SAMPLE')) {
      const ratio = this.parseSubExpression(ADDITIVE_PRIORITY);
      modifiers.sample = this.eatWord('OFFSET')
        ? { ratio, offset: this.parseSubExpression(ADDITIVE_PRIORITY) }
        : { ratio };
    }

    if (Object.keys(modifiers).length === 0) {
      return relation;
    }
    const span = this.spanFrom(start);
    if ('table' in relation) {
      return astNode({ table: { ...relation.table, ...modifiers }, span });
    }
    if ('table_function' in relation) {
      return astNode({ table_function: { ...relation.table_function, ...modifiers }, span });
    }
    if ('derived' in relation) {
      return astNode({ derived: { ...relation.derived, ...modifiers }, span });
    }
    return this.fail('a join cannot take an alias');
  }

  /** Is the cursor on `(a, b)` — a list of bare names — rather than the next clause? */
  private isAliasColumnList(): boolean {
    if (this.kind() !== T.OpeningRoundBracket) {
      return false;
    }
    let offset = 1;
    for (;;) {
      const kind = this.kind(offset);
      if (kind === T.ClosingRoundBracket) {
        return offset > 1;
      }
      if (kind !== T.BareWord && kind !== T.QuotedIdentifier && kind !== T.Comma) {
        return false;
      }
      offset++;
    }
  }

  // --- clause helpers ---

  private parseExpressionList(): ClickHouseExpression[] {
    const items: ClickHouseExpression[] = [];
    do {
      if (this.kind() === T.ClosingRoundBracket || this.atEnd()) {
        break;
      }
      items.push(this.parseExpressionMaybeAliased());
    } while (this.kind() === T.Comma && (this.advance(), true));
    return items;
  }

  /**
   * An expression that may bind an alias with `AS`. ClickHouse allows this
   * almost everywhere — inside parentheses, array literals and function
   * arguments — so `SELECT (dummy AS x) - 1` and `[0 AS x]` are valid. An
   * implicit alias (no `AS`) is only taken where `allowImplicit` says so.
   */
  private parseExpressionMaybeAliased(allowImplicit = false): ClickHouseExpression {
    const start = this.start();
    const expression = this.parseExpression();
    if (!this.eatWord('AS')) {
      if (!allowImplicit || !this.canStartImplicitAlias()) {
        return expression;
      }
    }
    const alias = this.parseName();
    return astNode({ aliased: { expression, alias }, span: this.spanFrom(start) });
  }

  /** Returns whether a bare `ALL` occupies the whole `ORDER BY` list. */
  private isOrderByAll(): boolean {
    if (!this.isWord('ALL')) {
      return false;
    }
    const next = this.kind(1);
    return (
      next === T.EndOfStream ||
      next === T.ClosingRoundBracket ||
      next === T.Semicolon ||
      (next === T.BareWord && !this.isAnyWord(SORT_CONTINUES_AFTER_ALL_NOT, 1))
    );
  }

  private parseOrderByAllModifiers(): ClickHouseOrderByAll {
    const all: ClickHouseOrderByAll = {};
    if (this.eatWord('DESC') || this.eatWord('DESCENDING')) {
      all.direction = 'desc';
    } else if (this.eatWord('ASC') || this.eatWord('ASCENDING')) {
      all.direction = 'asc';
    }
    if (this.eatWord('NULLS')) {
      if (this.eatWord('FIRST')) {
        all.nulls = 'first';
      } else if (this.eatWord('LAST')) {
        all.nulls = 'last';
      } else {
        this.fail('expected FIRST or LAST');
      }
    }
    return all;
  }

  private parseIntoOutfile(): ClickHouseIntoOutfile {
    if (this.kind() !== T.StringLiteral) {
      this.fail('expected a file path');
    }
    const outfile: ClickHouseIntoOutfile = {
      path: astNode({ string: { text: this.text() }, span: [this.start(), this.end()] }),
    };
    this.advance();
    if (this.eatPhrase('AND', 'STDOUT')) {
      outfile.stdout = true;
    }
    if (this.eatWord('APPEND')) {
      outfile.mode = 'append';
    } else if (this.eatWord('TRUNCATE')) {
      outfile.mode = 'truncate';
    }
    if (this.eatWord('COMPRESSION')) {
      if (this.kind() !== T.StringLiteral) {
        this.fail('expected a compression method');
      }
      const method: ClickHouseStringNode = astNode({
        string: { text: this.text() },
        span: [this.start(), this.end()],
      });
      this.advance();
      outfile.compression = this.eatWord('LEVEL')
        ? { method, level: this.parseExpression() }
        : { method };
    }
    return outfile;
  }

  private parseSortList(): ClickHouseSort[] {
    const items: ClickHouseSort[] = [];
    do {
      items.push(this.parseSortItem());
    } while (this.kind() === T.Comma && (this.advance(), true));
    return items;
  }

  /** One `ORDER BY` item with its direction, `NULLS`, `COLLATE`, and `WITH FILL` modifiers. */
  private parseSortItem(): ClickHouseSort {
    const sort: ClickHouseSort = { expression: this.parseExpressionMaybeAliased() };
    if (this.eatWord('DESC') || this.eatWord('DESCENDING')) {
      sort.direction = 'desc';
    } else if (this.eatWord('ASC') || this.eatWord('ASCENDING')) {
      sort.direction = 'asc';
    }
    // ClickHouse writes `NULLS` before `COLLATE`; both orders are read.
    for (;;) {
      if (sort.nulls === undefined && this.eatWord('NULLS')) {
        if (this.eatWord('FIRST')) {
          sort.nulls = 'first';
        } else if (this.eatWord('LAST')) {
          sort.nulls = 'last';
        } else {
          this.fail('expected FIRST or LAST');
        }
      } else if (sort.collate === undefined && this.eatWord('COLLATE')) {
        sort.collate = this.parseExpression();
      } else {
        break;
      }
    }
    if (this.eatPhrase('WITH', 'FILL')) {
      const fill: NonNullable<ClickHouseSort['fill']> = {};
      if (this.eatWord('FROM')) {
        fill.from = this.parseExpression();
      }
      if (this.eatWord('TO')) {
        fill.to = this.parseExpression();
      }
      if (this.eatWord('STEP')) {
        fill.step = this.parseExpression();
      }
      if (this.eatWord('STALENESS')) {
        fill.staleness = this.parseExpression();
      }
      sort.fill = fill;
    }
    return sort;
  }

  /** `INTERPOLATE (col AS expr, col)`: the name comes first and the expression follows. */
  private parseInterpolate(): ClickHouseInterpolation[] {
    const items: ClickHouseInterpolation[] = [];
    this.expect(T.OpeningRoundBracket, '(');
    if (this.kind() !== T.ClosingRoundBracket) {
      do {
        const column = this.parseName();
        if (this.eatWord('AS')) {
          items.push({ column, expression: this.parseExpression() });
        } else {
          items.push({ column });
        }
      } while (this.kind() === T.Comma && (this.advance(), true));
    }
    this.expect(T.ClosingRoundBracket, ')');
    return items;
  }

  private parseNamedWindows(): ClickHouseNamedWindow[] {
    const items: ClickHouseNamedWindow[] = [];
    do {
      const name = this.parseName();
      this.requireWord('AS');
      items.push({ name, spec: this.parseWindowSpec() });
    } while (this.kind() === T.Comma && (this.advance(), true));
    return items;
  }

  private parseWindowSpec(): ClickHouseWindowSpec {
    this.expect(T.OpeningRoundBracket, '(');
    const spec: ClickHouseWindowSpec = {};
    if (
      this.isName() &&
      !this.isWord('PARTITION') &&
      !this.isWord('ORDER') &&
      !this.isWord('ROWS') &&
      !this.isWord('RANGE') &&
      !this.isWord('GROUPS')
    ) {
      spec.parent = this.parseName();
    }
    if (this.eatPhrase('PARTITION', 'BY')) {
      spec.partition_by = this.parseExpressionList();
    }
    if (this.eatPhrase('ORDER', 'BY')) {
      spec.order_by = this.parseSortList();
    }
    if (this.isWord('ROWS') || this.isWord('RANGE') || this.isWord('GROUPS')) {
      spec.frame = this.parseWindowFrame();
    }
    this.expect(T.ClosingRoundBracket, ')');
    return spec;
  }

  private parseWindowFrame(): ClickHouseWindowFrame {
    const unit = this.text().toLowerCase() as ClickHouseWindowFrame['unit'];
    this.advance();
    if (this.eatWord('BETWEEN')) {
      const start = this.parseFrameBound();
      this.requireWord('AND');
      return { unit, start, end: this.parseFrameBound() };
    }
    return { unit, start: this.parseFrameBound() };
  }

  private parseFrameBound(): ClickHouseFrameBound {
    if (this.eatWord('UNBOUNDED')) {
      if (this.eatWord('PRECEDING')) {
        return { unbounded_preceding: {} };
      }
      if (this.eatWord('FOLLOWING')) {
        return { unbounded_following: {} };
      }
      return this.fail('expected PRECEDING or FOLLOWING');
    }
    if (this.eatPhrase('CURRENT', 'ROW')) {
      return { current_row: {} };
    }
    const offset = this.parseExpression();
    if (this.eatWord('PRECEDING')) {
      return { preceding: { offset } };
    }
    if (this.eatWord('FOLLOWING')) {
      return { following: { offset } };
    }
    return this.fail('expected PRECEDING or FOLLOWING');
  }

  /**
   * Is this a `SETTINGS` clause rather than a column called `Settings`? The
   * clause is followed by a setting name; the column by an operator, a comma,
   * or the next clause.
   */
  private isSettingsListStart(): boolean {
    return (
      this.isWord('SETTINGS') &&
      this.kind(1) === T.BareWord &&
      !CLAUSE_WORDS.has(this.text(1).toUpperCase()) &&
      (this.kind(2) === T.Equals ||
        this.kind(2) === T.Comma ||
        this.kind(2) === T.EndOfStream ||
        this.kind(2) === T.BareWord ||
        this.kind(2) === T.ClosingRoundBracket ||
        this.kind(2) === T.Semicolon)
    );
  }

  private parseSettingsList(): ClickHouseSetting[] {
    const items: ClickHouseSetting[] = [];
    do {
      const name = this.parseName();
      if (this.kind() === T.Equals) {
        this.advance();
        items.push({ name, value: this.parseSettingValue() });
      } else {
        items.push({ name });
      }
    } while (this.kind() === T.Comma && (this.advance(), true));
    return items;
  }

  /** A setting value: an expression, or the `{'k': 'v'}` map ClickHouse accepts only here. */
  private parseSettingValue(): ClickHouseExpression {
    if (this.kind() !== T.OpeningCurlyBrace || this.kind(1) === T.BareWord) {
      return this.parseExpression();
    }
    const start = this.start();
    this.advance();
    const entries: { key: ClickHouseExpression; value: ClickHouseExpression }[] = [];
    while (this.kind() !== T.ClosingCurlyBrace) {
      const key = this.parseExpression();
      this.expect(T.Colon, ':');
      entries.push({ key, value: this.parseExpression() });
      if (this.kind() !== T.Comma) {
        break;
      }
      this.advance();
    }
    this.expect(T.ClosingCurlyBrace, '}');
    return astNode({ map: { entries }, span: this.spanFrom(start) });
  }

  // --- expressions ---

  parseExpression(): ClickHouseExpression {
    return this.parseSubExpression(0);
  }

  /** Parses operators at or above `minPriority` in ClickHouse precedence order. */
  private parseSubExpression(minPriority: number): ClickHouseExpression {
    this.enter();
    let left = this.parseUnary();
    /** The n-ary call this loop is folding `a AND b AND c` into, if any. */
    let chain: ClickHouseCallNode | undefined;

    for (;;) {
      const operator = this.peekOperator();
      if (!operator || operator.entry.priority < minPriority) {
        break;
      }
      const { entry, tokens } = operator;
      const start = left.span?.[0] ?? this.start();

      if (entry.type === 'StartBetween' || entry.type === 'StartNotBetween') {
        this.p += tokens;
        const lower = this.parseSubExpression(BETWEEN_PRIORITY + 1);
        this.requireWord('AND');
        const upper = this.parseSubExpression(BETWEEN_PRIORITY + 1);
        const negated = entry.type === 'StartNotBetween';
        left = astNode({
          between: { expression: left, lower, upper, ...(negated ? { negated: true } : {}) },
          span: this.spanFrom(start),
        });
        chain = undefined;
        continue;
      }

      if (entry.type === 'IsNull' || entry.type === 'IsTruthValue') {
        this.p += tokens;
        left = astNode({
          call: { name: entry.fn, args: [left], operator: true },
          span: this.spanFrom(start),
        });
        chain = undefined;
        continue;
      }

      if (entry.type === 'Lambda') {
        this.p += tokens;
        const params = this.lambdaParams(left);
        const body = this.parseSubExpression(entry.priority);
        left = astNode({ lambda: { params, body }, span: this.spanFrom(start) });
        chain = undefined;
        continue;
      }

      if (entry.type === 'StartIf') {
        this.p += tokens;
        const whenTrue = this.parseSubExpression(0);
        this.expect(T.Colon, ': in a conditional');
        const whenFalse = this.parseSubExpression(CONDITIONAL_PRIORITY);
        left = astNode({
          call: { name: 'if', args: [left, whenTrue, whenFalse], operator: true },
          span: this.spanFrom(start),
        });
        chain = undefined;
        continue;
      }

      this.p += tokens;
      const isIn =
        entry.fn === 'in' ||
        entry.fn === 'notIn' ||
        entry.fn === 'globalIn' ||
        entry.fn === 'globalNotIn';
      const right = isIn
        ? this.parseInOperand(entry.priority + 1)
        : this.parseSubExpression(entry.priority + 1);
      if (
        LIKE_FUNCTIONS.has(entry.fn) &&
        this.isWord('ESCAPE') &&
        this.kind(1) === T.StringLiteral
      ) {
        // `a LIKE b ESCAPE c` is `like(a, b, c)`.
        this.advance();
        const escape: ClickHouseExpression = astNode({
          string: { text: this.text() },
          span: [this.start(), this.end()],
        });
        this.advance();
        left = astNode({
          call: { name: entry.fn, args: [left, right, escape], operator: true },
          span: this.spanFrom(start),
        });
        chain = undefined;
        continue;
      }

      if (
        MERGEABLE_FUNCTIONS.has(entry.fn) &&
        chain !== undefined &&
        chain.call.name === entry.fn
      ) {
        // ClickHouse parses `a AND b AND c` as `and(a, b, c)`. Parentheses keep
        // `(a AND b) AND c` as nested calls.
        chain.call.args.push(right);
        chain.span = this.spanFrom(start);
        continue;
      }
      const call: ClickHouseCallNode = astNode({
        call: { name: entry.fn, args: [left, right], operator: true },
        span: this.spanFrom(start),
      });
      left = call;
      chain = MERGEABLE_FUNCTIONS.has(entry.fn) ? call : undefined;
    }

    this.leave();
    return left;
  }

  /** The parameter names on the left of `->`: one identifier, or a tuple of them. */
  private lambdaParams(left: ClickHouseExpression): string[] {
    const names: string[] = [];
    const items = 'tuple' in left ? left.tuple.items : [left];
    for (const item of items) {
      if (!('identifier' in item) || item.identifier.parts.length !== 1) {
        this.fail('a lambda parameter must be a plain name');
      }
      const part = item.identifier.parts[0]!;
      if (typeof part !== 'string') {
        this.fail('a lambda parameter must be a plain name');
      }
      names.push(part);
    }
    return names;
  }

  /** Parses the right side of `IN` as a subquery, tuple, or precedence-bound expression. */
  private parseInOperand(priority: number): ClickHouseExpression {
    if (this.kind() === T.OpeningRoundBracket) {
      const start = this.start();
      this.advance();
      if (this.isSelectStart()) {
        const query = this.parseQueryExpression();
        this.expect(T.ClosingRoundBracket, ')');
        return astNode({ subquery: { query }, span: this.spanFrom(start) });
      }
      const items = this.parseExpressionList();
      this.expect(T.ClosingRoundBracket, ')');
      return astNode({ tuple: { items }, span: this.spanFrom(start) });
    }
    return this.parseSubExpression(priority);
  }

  private parseUnary(): ClickHouseExpression {
    const start = this.start();
    if (this.isWord('NOT')) {
      // Here `NOT` is the prefix operator; infix forms follow a left operand.
      this.advance();
      const operand = this.parseSubExpression(UNARY_NOT.priority + 1);
      return astNode({
        call: { name: 'not', args: [operand], operator: true },
        span: this.spanFrom(start),
      });
    }
    if (this.kind() === T.Minus && this.kind(1) === T.Number) {
      // ClickHouse includes a leading minus in a numeric literal. `-1::Int32`
      // casts `-1`; `-x::Int32` negates a cast.
      this.advance();
      this.advance();
      return this.parsePostfix(
        astNode({
          number: { text: this.source.slice(start, this.prevEnd()) },
          span: this.spanFrom(start),
        }),
      );
    }
    if (this.kind() === T.Minus) {
      this.advance();
      // One above its own priority, as ClickHouse parses it: `-ts AT TIME
      // ZONE 'UTC'` is `toTimeZone(negate(ts), 'UTC')`.
      const operand = this.parseSubExpression(UNARY_NEGATE.priority + 1);
      return astNode({
        call: { name: 'negate', args: [operand], operator: true },
        span: this.spanFrom(start),
      });
    }
    if (this.kind() === T.Plus) {
      // Unary plus is a no-op to ClickHouse, which drops it.
      this.advance();
      return this.parseUnary();
    }
    return this.parsePostfix(this.parsePrimary());
  }

  /** `::`, `[…]` and `.field` bind tighter than every binary operator. */
  private parsePostfix(operand: ClickHouseExpression): ClickHouseExpression {
    let left = operand;
    const start = left.span?.[0] ?? this.start();
    for (;;) {
      const kind = this.kind();
      if (kind === T.DoubleColon) {
        this.advance();
        const type = this.parseTypeName();
        left = astNode({
          cast: { expression: left, type, operator: true },
          span: this.spanFrom(start),
        });
        continue;
      }
      if (kind === T.OpeningSquareBracket) {
        this.advance();
        if (this.kind() === T.ClosingSquareBracket && 'identifier' in left) {
          // `json.a[]` names the elements of an array inside a JSON column.
          this.advance();
          const parts = [...left.identifier.parts];
          const last = parts[parts.length - 1]!;
          if (typeof last !== 'string') {
            this.fail('expected an index');
          }
          parts[parts.length - 1] = `${last}[]`;
          left = astNode({ identifier: { parts }, span: this.spanFrom(start) });
          continue;
        }
        const index = this.parseExpression();
        this.expect(T.ClosingSquareBracket, ']');
        left = astNode({
          call: { name: 'arrayElement', args: [left, index], operator: true },
          span: this.spanFrom(start),
        });
        continue;
      }
      if (kind === T.Dot) {
        const next = this.kind(1);
        if (this.isWord('COLUMNS', 1) && this.kind(2) === T.OpeningRoundBracket) {
          const qualifier = this.qualifierOf(left);
          this.advance();
          this.advance();
          this.advance();
          const match = this.parseColumnsMatch();
          this.expect(T.ClosingRoundBracket, ')');
          const transformers = this.parseColumnsTransformers();
          left = astNode({
            columns: { qualifier, match, ...(transformers ? { transformers } : {}) },
            span: this.spanFrom(start),
          });
          continue;
        }
        if (next === T.Asterisk) {
          const qualifier = this.qualifierOf(left);
          this.advance();
          this.advance();
          left = astNode({
            star: { qualifier, ...this.parseStarTail() },
            span: this.spanFrom(start),
          });
          continue;
        }
        if (next === T.Number) {
          this.advance();
          const field: ClickHouseExpression = astNode({
            number: { text: this.text() },
            span: [this.start(), this.end()],
          });
          this.advance();
          left = astNode({
            call: { name: 'tupleElement', args: [left, field], operator: true },
            span: this.spanFrom(start),
          });
          continue;
        }
        if (next === T.Minus && this.kind(2) === T.Number) {
          // `tuple.-1` counts from the end.
          this.advance();
          const fieldStart = this.start();
          this.advance();
          this.advance();
          const field: ClickHouseExpression = astNode({
            number: { text: this.source.slice(fieldStart, this.prevEnd()) },
            span: [fieldStart, this.prevEnd()],
          });
          left = astNode({
            call: { name: 'tupleElement', args: [left, field], operator: true },
            span: this.spanFrom(start),
          });
          continue;
        }
        if (next === T.BareWord || next === T.QuotedIdentifier || next === T.OpeningCurlyBrace) {
          this.advance();
          const part = this.parseIdentifierPart();
          left = this.appendPart(left, part, start);
          continue;
        }
        if (next === T.At || next === T.Caret || next === T.Colon) {
          // `json.@meta`, `json.^path` and `json.:Type` read JSON subcolumns; the
          // marker is part of the name ClickHouse resolves.
          this.advance();
          const marker = this.text();
          this.advance();
          const part =
            next === T.Colon && this.kind() !== T.QuotedIdentifier
              ? this.parseTypeName()
              : this.parseName();
          left = this.appendPart(left, marker + part, start);
          continue;
        }
        this.fail('expected a field after .');
      }
      break;
    }
    return left;
  }

  /** The identifier a `.*` or `.COLUMNS(…)` qualifies. */
  private qualifierOf(left: ClickHouseExpression): ClickHouseIdentifier {
    if ('identifier' in left) {
      return left.identifier;
    }
    return this.fail('only a name can qualify * or COLUMNS');
  }

  /**
   * `left.part`: extend a compound name, or read a field off any other
   * expression as ClickHouse does, with `tupleElement(left, 'part')`.
   */
  private appendPart(
    left: ClickHouseExpression,
    part: ClickHouseIdentifierPart,
    start: number,
  ): ClickHouseExpression {
    if ('identifier' in left) {
      return astNode({
        identifier: { parts: [...left.identifier.parts, part] },
        span: this.spanFrom(start),
      });
    }
    const fieldSpan: ClickHouseSpan = [this.start(-1), this.prevEnd()];
    const field: ClickHouseExpression =
      typeof part === 'string'
        ? astNode({
            string: { text: `'${part.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'` },
            span: fieldSpan,
          })
        : astNode({ param: part, span: fieldSpan });
    return astNode({
      call: { name: 'tupleElement', args: [left, field], operator: true },
      span: this.spanFrom(start),
    });
  }

  private parsePrimary(): ClickHouseExpression {
    this.enter();
    const start = this.start();
    const kind = this.kind();
    let node: ClickHouseExpression;

    switch (kind) {
      case T.Number: {
        node = astNode({ number: { text: this.text() }, span: [start, this.end()] });
        this.advance();
        break;
      }
      case T.StringLiteral:
      case T.HereDoc: {
        node = astNode({ string: { text: this.text() }, span: [start, this.end()] });
        this.advance();
        break;
      }
      case T.Asterisk: {
        this.advance();
        node = astNode({ star: this.parseStarTail(), span: this.spanFrom(start) });
        break;
      }
      case T.OpeningSquareBracket: {
        this.advance();
        const items: ClickHouseExpression[] = [];
        while (this.kind() !== T.ClosingSquareBracket) {
          items.push(this.parseExpressionMaybeAliased(true));
          if (this.kind() !== T.Comma) {
            break;
          }
          this.advance();
        }
        this.expect(T.ClosingSquareBracket, ']');
        node = astNode({ array: { items }, span: this.spanFrom(start) });
        break;
      }
      case T.OpeningCurlyBrace: {
        node = this.parseParameter();
        if (this.kind() === T.Dot && (this.isName(1) || this.kind(1) === T.OpeningCurlyBrace)) {
          node = astNode({
            identifier: this.parseIdentifierStartingWithParam(start, node.param),
            span: this.spanFrom(start),
          });
        }
        break;
      }
      case T.OpeningRoundBracket: {
        this.advance();
        if (this.isAnyWord(OPAQUE_STATEMENT_WORDS)) {
          const query = this.parseOpaqueParenthesized(start);
          node = astNode({ subquery: { query }, span: this.spanFrom(start) });
          break;
        }
        if (this.isSelectStart()) {
          let query = this.parseQueryExpression();
          this.expect(T.ClosingRoundBracket, ')');
          if (this.isSetOperator()) {
            // `view((SELECT …) UNION ALL SELECT …)`: the parenthesised select
            // is the first operand of a chain.
            query = this.parseSetOperationTail(query, start);
          }
          node = astNode({ subquery: { query }, span: this.spanFrom(start) });
          break;
        }
        if (this.kind() === T.ClosingRoundBracket) {
          this.advance();
          node = astNode({ tuple: { items: [] }, span: this.spanFrom(start) });
          break;
        }
        const items = this.parseExpressionList();
        const trailingComma = this.stream.kinds[this.sig[this.p - 1]!] === T.Comma;
        this.expect(T.ClosingRoundBracket, ')');
        if (items.length === 1 && !trailingComma) {
          // Grouping parentheses. The printer re-derives them from precedence.
          node = items[0]!;
          break;
        }
        node = astNode({ tuple: { items }, span: this.spanFrom(start) });
        break;
      }
      case T.DoubleAt: {
        // `@@name`, a MySQL-compatible variable reference.
        this.advance();
        if (this.kind() !== T.BareWord) {
          this.fail('expected a variable name after @@');
        }
        this.advance();
        node = astNode({
          identifier: { parts: [this.source.slice(start, this.prevEnd())] },
          span: this.spanFrom(start),
        });
        break;
      }
      case T.BareWord:
      case T.QuotedIdentifier: {
        node = this.parseWordPrimary(start);
        break;
      }
      default:
        this.fail('expected an expression');
    }
    this.leave();
    return node;
  }

  /** `{name:Type}`. The cursor is on the opening brace. */
  private parseParameter(): { param: ClickHouseQueryParameter; span: ClickHouseSpan } {
    const start = this.start();
    this.expect(T.OpeningCurlyBrace, '{');
    if (this.kind() !== T.BareWord) {
      this.fail('expected a parameter name');
    }
    const name = this.text();
    this.advance();
    this.expect(T.Colon, ':');
    const typeStart = this.start();
    // The type runs to the closing brace; parentheses nest inside it.
    let depth = 0;
    while (!(this.kind() === T.ClosingCurlyBrace && depth === 0)) {
      const kind = this.kind();
      if (kind === T.EndOfStream) {
        this.fail('unterminated parameter');
      }
      if (kind === T.OpeningRoundBracket) {
        depth++;
      } else if (kind === T.ClosingRoundBracket) {
        depth--;
      }
      this.advance();
    }
    const type = this.source.slice(typeStart, this.prevEnd());
    if (type.length === 0) {
      this.fail('expected a parameter type');
    }
    this.advance();
    return astNode({ param: { name, type }, span: this.spanFrom(start) });
  }

  /** A name whose first part is a `{db:Identifier}` parameter, in table or column position. */
  private parseIdentifierStartingWithParam(
    start: number,
    first?: ClickHouseQueryParameter,
  ): ClickHouseIdentifier {
    const parts: ClickHouseIdentifierPart[] = [first ?? this.parseParameter().param];
    while (this.kind() === T.Dot && (this.isName(1) || this.kind(1) === T.OpeningCurlyBrace)) {
      this.advance();
      parts.push(this.parseIdentifierPart());
    }
    void start;
    return { parts };
  }

  private parseIdentifierPart(): ClickHouseIdentifierPart {
    if (this.kind() === T.OpeningCurlyBrace) {
      return this.parseParameter().param;
    }
    return this.parseName();
  }

  private parseWordPrimary(start: number): ClickHouseExpression {
    if (this.kind() === T.BareWord) {
      const word = this.text().toUpperCase();
      switch (word) {
        case 'NULL':
          this.advance();
          return astNode({ null: {}, span: this.spanFrom(start) });
        case 'TRUE':
        case 'FALSE':
          this.advance();
          return astNode({ bool: { value: word === 'TRUE' }, span: this.spanFrom(start) });
        case 'CASE':
          return this.parseCase(start);
        case 'CAST':
          if (this.kind(1) === T.OpeningRoundBracket) {
            return this.parseCast(start);
          }
          break;
        case 'EXTRACT':
          // Only the SQL-standard `EXTRACT(unit FROM x)`; `extract(haystack,
          // pattern)` is an ordinary two-argument function.
          if (
            this.kind(1) === T.OpeningRoundBracket &&
            this.kind(2) === T.BareWord &&
            this.isWord('FROM', 3)
          ) {
            return this.parseExtract(start);
          }
          break;
        case 'INTERVAL':
          if (this.canStartIntervalValue(this.kind(1))) {
            return this.parseInterval(start);
          }
          break;
        case 'EXISTS':
          if (this.kind(1) === T.OpeningRoundBracket && this.isSelectStart(2)) {
            this.advance();
            const operand = this.parsePrimary();
            return astNode({
              call: { name: 'exists', args: [operand], operator: true },
              span: this.spanFrom(start),
            });
          }
          break;
        case 'COLUMNS':
          if (this.kind(1) === T.OpeningRoundBracket) {
            this.advance();
            this.advance();
            const match = this.parseColumnsMatch();
            this.expect(T.ClosingRoundBracket, ')');
            const transformers = this.parseColumnsTransformers();
            return astNode({
              columns: { match, ...(transformers ? { transformers } : {}) },
              span: this.spanFrom(start),
            });
          }
          break;
        case 'DATE':
        case 'TIMESTAMP':
          // `DATE '2020-01-01'` is `toDate('2020-01-01')` to ClickHouse.
          if (this.kind(1) === T.StringLiteral) {
            this.advance();
            const literal: ClickHouseExpression = astNode({
              string: { text: this.text() },
              span: [this.start(), this.end()],
            });
            this.advance();
            return astNode({
              call: { name: word === 'DATE' ? 'toDate' : 'toDateTime', args: [literal] },
              span: this.spanFrom(start),
            });
          }
          break;
        default:
          break;
      }
    }
    if (this.kind(1) === T.OpeningRoundBracket) {
      return this.parseFunctionCall(start);
    }
    return astNode({ identifier: this.parseIdentifier(), span: this.spanFrom(start) });
  }

  /** Parses dotted names without consuming `.COLUMNS(...)` or `.*` suffixes. */
  private parseIdentifier(): ClickHouseIdentifier {
    if (!this.isName()) {
      this.fail('expected an identifier');
    }
    const parts: ClickHouseIdentifierPart[] = [this.parseName()];
    while (
      this.kind() === T.Dot &&
      (this.isName(1) || this.kind(1) === T.OpeningCurlyBrace) &&
      !(this.isWord('COLUMNS', 1) && this.kind(2) === T.OpeningRoundBracket)
    ) {
      this.advance();
      parts.push(this.parseIdentifierPart());
    }
    return { parts };
  }

  private parseFunctionCall(start: number): ClickHouseExpression {
    const name = this.parseName();
    this.advance(); // (

    const call: ClickHouseCallNode['call'] = { name, args: [] };
    if (this.isDistinctModifier()) {
      call.distinct = true;
      this.advance();
    } else if (
      this.isWord('ALL') &&
      this.kind(1) !== T.Comma &&
      this.kind(1) !== T.ClosingRoundBracket
    ) {
      this.advance();
    }
    const upper = name.toUpperCase();
    if (upper === 'TRIM' && this.isAnyWord(TRIM_WORDS)) {
      return this.parseTrim(start);
    }
    if (upper === 'SUBSTRING' || upper === 'POSITION' || upper === 'OVERLAY') {
      const desugared = this.parseStandardArgumentForm(start, upper);
      if (desugared !== undefined) {
        return desugared;
      }
    }
    call.args = this.kind() === T.ClosingRoundBracket ? [] : this.parseFunctionArguments();
    this.expect(T.ClosingRoundBracket, ')');

    // Parametric aggregates: `quantile(0.9)(x)`.
    if (this.kind() === T.OpeningRoundBracket) {
      this.advance();
      call.parameters = call.args;
      if (this.isDistinctModifier()) {
        call.distinct = true;
        this.advance();
      }
      call.args = this.kind() === T.ClosingRoundBracket ? [] : this.parseFunctionArguments();
      this.expect(T.ClosingRoundBracket, ')');
    }

    if ((this.isWord('IGNORE') || this.isWord('RESPECT')) && this.isWord('NULLS', 1)) {
      call.nulls = this.isWord('IGNORE') ? 'ignore' : 'respect';
      this.p += 2;
    }

    if (this.isWord('FILTER') && this.kind(1) === T.OpeningRoundBracket) {
      this.advance();
      this.advance();
      this.requireWord('WHERE');
      call.filter = this.parseExpression();
      this.expect(T.ClosingRoundBracket, ')');
    }

    if (this.eatWord('OVER')) {
      call.over = this.kind() === T.OpeningRoundBracket ? this.parseWindowSpec() : this.parseName();
    }
    return astNode({ call, span: this.spanFrom(start) });
  }

  /** `DISTINCT` as a modifier, not a column called `distinct`. */
  private isDistinctModifier(): boolean {
    return (
      this.isWord('DISTINCT') && this.kind(1) !== T.Comma && this.kind(1) !== T.ClosingRoundBracket
    );
  }

  /**
   * `TRIM(BOTH c FROM s)`, `TRIM(LEADING FROM s)`: ClickHouse reads these as
   * `trimBoth(s, c)`, `trimLeft(s)`. The cursor is on the direction word.
   */
  private parseTrim(start: number): ClickHouseExpression {
    const fn = TRIM_FUNCTIONS[this.text().toUpperCase()]!;
    this.advance();
    let characters: ClickHouseExpression | undefined;
    if (!this.isWord('FROM')) {
      characters = this.parseExpressionMaybeAliased(true);
    }
    this.requireWord('FROM');
    const subject = this.parseExpressionMaybeAliased(true);
    this.expect(T.ClosingRoundBracket, ')');
    return astNode({
      call: { name: fn, args: characters === undefined ? [subject] : [subject, characters] },
      span: this.spanFrom(start),
    });
  }

  /**
   * Parses SQL-standard `SUBSTRING` and `POSITION` argument forms. Returns
   * `undefined` for comma-separated arguments.
   */
  private parseStandardArgumentForm(
    start: number,
    upper: string,
  ): ClickHouseExpression | undefined {
    const save = this.p;
    if (this.kind() === T.ClosingRoundBracket) {
      return undefined;
    }
    // `POSITION(needle IN haystack)`: the needle stops before `IN`, which would
    // otherwise be read as the operator.
    const first =
      upper === 'POSITION' ? this.parseSubExpression(IN_PRIORITY + 1) : this.parseExpression();
    if (upper === 'OVERLAY' && !this.isWord('PLACING')) {
      this.p = save;
      return undefined;
    }
    if (upper === 'SUBSTRING' && this.eatWord('FROM')) {
      const args = [first, this.parseExpression()];
      if (this.eatWord('FOR')) {
        args.push(this.parseExpression());
      }
      this.expect(T.ClosingRoundBracket, ')');
      return astNode({ call: { name: 'substring', args }, span: this.spanFrom(start) });
    }
    if (upper === 'POSITION' && this.eatWord('IN')) {
      const haystack = this.parseExpression();
      this.expect(T.ClosingRoundBracket, ')');
      return astNode({
        call: { name: 'position', args: [haystack, first] },
        span: this.spanFrom(start),
      });
    }
    if (upper === 'OVERLAY' && this.eatWord('PLACING')) {
      // `OVERLAY(s PLACING r FROM p [FOR l])` is `overlay(s, r, p, l)`; the
      // positions may also follow as ordinary comma-separated arguments.
      const args = [first, this.parseExpression()];
      if (this.eatWord('FROM')) {
        args.push(this.parseExpression());
        if (this.eatWord('FOR')) {
          args.push(this.parseExpression());
        }
      } else {
        while (this.kind() === T.Comma) {
          this.advance();
          args.push(this.parseExpression());
        }
      }
      this.expect(T.ClosingRoundBracket, ')');
      return astNode({ call: { name: 'overlay', args }, span: this.spanFrom(start) });
    }
    this.p = save;
    return undefined;
  }

  /** Parses function arguments, including query expressions, lambdas, and `SETTINGS` text. */
  private parseFunctionArguments(): ClickHouseExpression[] {
    const items: ClickHouseExpression[] = [];
    do {
      if (this.kind() === T.ClosingRoundBracket) {
        break;
      }
      if (this.isSettingsListStart()) {
        const start = this.start();
        this.advance();
        this.parseSettingsList();
        items.push(
          astNode({
            raw: { sql: this.source.slice(start, this.prevEnd()) },
            span: this.spanFrom(start),
          }),
        );
        break;
      }
      if (this.isSelectStart()) {
        // `view(SELECT …)`: a bare query as an argument.
        const start = this.start();
        const query = this.parseQueryExpression();
        const subquery: ClickHouseExpression = astNode({
          subquery: { query },
          span: this.spanFrom(start),
        });
        if (this.eatWord('AS')) {
          const alias = this.parseName();
          items.push(
            astNode({ aliased: { expression: subquery, alias }, span: this.spanFrom(start) }),
          );
        } else {
          items.push(subquery);
        }
        continue;
      }
      const lambda = this.tryParseBareLambda();
      items.push(lambda ?? this.parseExpressionMaybeAliased(true));
    } while (this.kind() === T.Comma && (this.advance(), true));
    return items;
  }

  /** `a, b -> body` at the start of an argument: a lambda whose parameter list has no parentheses. */
  private tryParseBareLambda(): ClickHouseExpression | undefined {
    if (this.kind() !== T.BareWord) {
      return undefined;
    }
    let offset = 1;
    while (this.kind(offset) === T.Comma && this.kind(offset + 1) === T.BareWord) {
      offset += 2;
    }
    if (offset === 1 || this.kind(offset) !== T.Arrow) {
      return undefined;
    }
    const start = this.start();
    const params: string[] = [];
    for (;;) {
      params.push(this.parseName());
      if (this.kind() !== T.Comma) {
        break;
      }
      this.advance();
    }
    this.expect(T.Arrow, '->');
    const body = this.parseSubExpression(1);
    return astNode({ lambda: { params, body }, span: this.spanFrom(start) });
  }

  /** What may follow a `*`: a `LIKE` matcher, then transformers. */
  private parseStarTail(): {
    like?: ClickHouseStarMatcher;
    transformers?: ClickHouseColumnsTransformer[];
  } {
    const tail: { like?: ClickHouseStarMatcher; transformers?: ClickHouseColumnsTransformer[] } =
      {};
    const negated = this.isWord('NOT') && (this.isWord('LIKE', 1) || this.isWord('ILIKE', 1));
    if (negated) {
      this.advance();
    }
    if ((this.isWord('LIKE') || this.isWord('ILIKE')) && this.kind(1) === T.StringLiteral) {
      const insensitive = this.isWord('ILIKE');
      this.advance();
      const pattern: ClickHouseStringNode = astNode({
        string: { text: this.text() },
        span: [this.start(), this.end()],
      });
      this.advance();
      tail.like = {
        pattern,
        ...(insensitive ? { insensitive: true } : {}),
        ...(negated ? { negated: true } : {}),
      };
    } else if (negated) {
      this.p--;
    }
    const transformers = this.parseColumnsTransformers();
    if (transformers !== undefined) {
      tail.transformers = transformers;
    }
    return tail;
  }

  /** `COLUMNS('regex')` or `COLUMNS(a, b)`; the cursor is inside the parentheses. */
  private parseColumnsMatch(): ClickHouseColumnsMatch {
    if (this.kind() === T.StringLiteral) {
      const pattern: ClickHouseColumnsMatch = {
        pattern: astNode({ string: { text: this.text() }, span: [this.start(), this.end()] }),
      };
      this.advance();
      return pattern;
    }
    const names: ClickHouseIdentifier[] = [];
    do {
      names.push(this.parseIdentifier());
    } while (this.kind() === T.Comma && (this.advance(), true));
    return { names };
  }

  /** `EXCEPT (…)`, `REPLACE (…)` and `APPLY (…)` after a `*` or `COLUMNS(…)`. */
  private parseColumnsTransformers(): ClickHouseColumnsTransformer[] | undefined {
    const transformers: ClickHouseColumnsTransformer[] = [];
    for (;;) {
      if (this.isWord('EXCEPT') && !this.isSelectStart(1)) {
        this.advance();
        const strict = this.eatWord('STRICT');
        let match: ClickHouseColumnsMatch;
        if (this.kind() === T.OpeningRoundBracket) {
          this.advance();
          match = this.parseColumnsMatch();
          this.expect(T.ClosingRoundBracket, ')');
        } else if (this.kind() === T.StringLiteral) {
          match = this.parseColumnsMatch();
        } else {
          // Without parentheses `EXCEPT a, b` excludes `a` and selects `b`.
          match = { names: [this.parseIdentifier()] };
        }
        transformers.push({ except: { ...(strict ? { strict: true } : {}), match } });
        continue;
      }
      if (this.isWord('REPLACE')) {
        this.advance();
        const strict = this.eatWord('STRICT');
        const parenthesised = this.kind() === T.OpeningRoundBracket;
        if (parenthesised) {
          this.advance();
        }
        const items: { expression: ClickHouseExpression; name: string }[] = [];
        do {
          const expression = this.parseExpression();
          this.requireWord('AS');
          items.push({ expression, name: this.parseName() });
        } while (parenthesised && this.kind() === T.Comma && (this.advance(), true));
        if (parenthesised) {
          this.expect(T.ClosingRoundBracket, ')');
        }
        transformers.push({ replace: { ...(strict ? { strict: true } : {}), items } });
        continue;
      }
      if (this.isWord('APPLY')) {
        this.advance();
        const parenthesised = this.kind() === T.OpeningRoundBracket;
        if (parenthesised) {
          this.advance();
        }
        const expression = this.tryParseBareLambda() ?? this.parseExpression();
        if (parenthesised) {
          this.expect(T.ClosingRoundBracket, ')');
        }
        transformers.push({ apply: { expression } });
        continue;
      }
      break;
    }
    return transformers.length > 0 ? transformers : undefined;
  }

  private parseCase(start: number): ClickHouseExpression {
    this.advance(); // CASE
    let operand: ClickHouseExpression | undefined;
    if (!this.isWord('WHEN')) {
      operand = this.parseExpression();
    }
    const branches: { when: ClickHouseExpression; then: ClickHouseExpression }[] = [];
    while (this.eatWord('WHEN')) {
      const when = this.parseExpression();
      this.requireWord('THEN');
      branches.push({ when, then: this.parseExpression() });
    }
    if (branches.length === 0) {
      this.fail('expected WHEN in a CASE expression');
    }
    let elseValue: ClickHouseExpression | undefined;
    if (this.eatWord('ELSE')) {
      elseValue = this.parseExpression();
    }
    this.requireWord('END');
    return astNode({
      case: {
        ...(operand !== undefined ? { operand } : {}),
        branches,
        ...(elseValue !== undefined ? { else: elseValue } : {}),
      },
      span: this.spanFrom(start),
    });
  }

  /**
   * `CAST(x AS T)`. The value may bind its own alias first — `cast(x AS name
   * AS Type)` and `cast('1' lhs AS UInt32)` both do — so an `AS` followed by
   * a name that is itself followed by another `AS` is an alias, not the type.
   * `cast(x, 'T')` is an ordinary call and is parsed as one.
   */
  private parseCast(start: number): ClickHouseExpression {
    const save = this.p;
    this.advance(); // CAST
    this.advance(); // (
    let value = this.parseExpression();
    const explicitAlias = this.isWord('AS') && this.isName(1) && this.isWord('AS', 2);
    const implicitAlias = this.isName() && !this.isWord('AS') && this.isWord('AS', 1);
    if (explicitAlias || implicitAlias) {
      const aliasStart = value.span?.[0] ?? start;
      this.eatWord('AS');
      const alias = this.parseName();
      value = astNode({ aliased: { expression: value, alias }, span: this.spanFrom(aliasStart) });
    }
    if (!this.eatWord('AS')) {
      // The comma form: back up and parse it as the call it is.
      this.p = save;
      return this.parseFunctionCall(start);
    }
    const type = this.parseTypeName();
    this.expect(T.ClosingRoundBracket, ')');
    return astNode({ cast: { expression: value, type }, span: this.spanFrom(start) });
  }

  private parseExtract(start: number): ClickHouseExpression {
    this.advance(); // EXTRACT
    this.advance(); // (
    const unit = this.text();
    this.advance();
    this.requireWord('FROM');
    const expression = this.parseExpressionMaybeAliased(true);
    this.expect(T.ClosingRoundBracket, ')');
    return astNode({ extract: { unit, expression }, span: this.spanFrom(start) });
  }

  /** Can the token kind open the quantity of `INTERVAL …`? Otherwise `interval` is a column. */
  private canStartIntervalValue(kind: number): boolean {
    return (
      kind === T.Number ||
      kind === T.StringLiteral ||
      kind === T.Minus ||
      kind === T.OpeningRoundBracket ||
      kind === T.OpeningCurlyBrace ||
      kind === T.OpeningSquareBracket ||
      ((kind === T.BareWord || kind === T.QuotedIdentifier) &&
        !this.isWord('AS', 1) &&
        !this.isAnyWord(NOT_AN_ALIAS, 1))
    );
  }

  /**
   * `INTERVAL 1 DAY`. The quantity is a full arithmetic expression —
   * `INTERVAL number - 15 MONTH` is `(number - 15)` months — parsed at additive
   * priority, which stops before the unit keyword.
   */
  private parseInterval(start: number): ClickHouseExpression {
    this.advance(); // INTERVAL
    let value = this.parseSubExpression(ADDITIVE_PRIORITY);
    if (this.isWord('AS') && this.isName(1) && this.isAnyWord(INTERVAL_UNITS, 2)) {
      const aliasStart = value.span?.[0] ?? start;
      this.advance();
      const alias = this.parseName();
      value = astNode({ aliased: { expression: value, alias }, span: this.spanFrom(aliasStart) });
    }
    if (this.isAnyWord(INTERVAL_UNITS)) {
      const unit = this.text();
      this.advance();
      if (this.isWord('TO') && this.isAnyWord(INTERVAL_UNITS, 1)) {
        // `INTERVAL '1:30' HOUR TO MINUTE` spans a range of units.
        this.advance();
        const toUnit = this.text();
        this.advance();
        return astNode({ interval: { value, unit, to_unit: toUnit }, span: this.spanFrom(start) });
      }
      return astNode({ interval: { value, unit }, span: this.spanFrom(start) });
    }
    return astNode({ interval: { value }, span: this.spanFrom(start) });
  }

  /** Returns a type name as written in a cast or JSON subcolumn. */
  private parseTypeName(): string {
    const start = this.start();
    this.consumeTypeName();
    return this.source.slice(start, this.prevEnd());
  }

  private consumeTypeName(): void {
    if (!this.isName()) {
      // A type given as an expression, as in `x::{t:String}` or a number.
      this.parseSubExpression(POSTFIX_PRIORITY);
      return;
    }
    const first = this.text().toUpperCase();
    this.advance();
    const suffixes = TYPE_SUFFIX_WORDS.get(first);
    if (suffixes) {
      for (const words of suffixes) {
        if (matchPhrase(this.source, this.stream, this.sig, this.p, words) > 0) {
          this.p += words.length;
          break;
        }
      }
    }
    if (this.kind() !== T.OpeningRoundBracket) {
      return;
    }
    this.advance();
    while (this.kind() !== T.ClosingRoundBracket) {
      this.consumeTypeArgument();
      if (this.kind() !== T.Comma) {
        break;
      }
      this.advance();
    }
    this.expect(T.ClosingRoundBracket, ')');
  }

  private consumeTypeArgument(): void {
    const kind = this.kind();
    if (kind === T.Number || kind === T.Minus) {
      this.parseSubExpression(ADDITIVE_PRIORITY);
      return;
    }
    if (kind === T.StringLiteral) {
      this.advance();
      if (this.kind() === T.Equals) {
        // An `Enum8('a' = 1)` entry.
        this.advance();
        this.parseSubExpression(ADDITIVE_PRIORITY);
      }
      return;
    }
    if (this.eatWord('SKIP')) {
      // `JSON(SKIP a.b)` and `JSON(SKIP REGEXP 'a\\.b')`.
      if (this.eatWord('REGEXP')) {
        this.expect(T.StringLiteral, 'a pattern');
        return;
      }
      this.consumeTypePath();
      return;
    }
    if (this.isName()) {
      const next = this.kind(1);
      if (next === T.Dot) {
        // `JSON(a.b.c Bool)` types one path inside a JSON column.
        this.consumeTypePath();
        this.consumeTypeName();
        return;
      }
      if (next === T.Equals) {
        // `Dynamic(max_types = 3)`.
        this.advance();
        this.advance();
        this.parseSubExpression(ADDITIVE_PRIORITY);
        return;
      }
      if (next === T.BareWord || next === T.QuotedIdentifier) {
        // `x UInt64`, a named tuple field.
        this.advance();
        this.consumeTypeName();
        return;
      }
      this.consumeTypeName();
      return;
    }
    this.parseExpression();
  }

  private consumeTypePath(): void {
    this.parseName();
    while (this.kind() === T.Dot && this.isName(1)) {
      this.advance();
      this.advance();
    }
  }

  // --- operator lookahead ---

  /** Returns the operator and token count `offset` tokens ahead of the cursor. */
  private peekOperator(offset = 0): { entry: OperatorEntry; tokens: number } | null {
    const punct = PUNCT_OPERATORS.get(this.kind(offset));
    if (punct) {
      return { entry: punct, tokens: 1 };
    }
    const index = this.p + offset;
    const key = wordKey(this.source, this.stream, this.sig[index] ?? 0);
    if (key === -1) {
      return null;
    }
    const bucket = KEYWORD_OPERATORS.get(key);
    if (!bucket) {
      return null;
    }
    for (const candidate of bucket) {
      const matched = matchPhrase(this.source, this.stream, this.sig, index, candidate.words);
      if (matched > 0) {
        return { entry: candidate.entry, tokens: matched };
      }
    }
    return null;
  }

  // --- entry points ---

  runQuery(): ClickHouseQueryExpression {
    const root = this.parseQueryExpression();
    this.finish();
    return root;
  }

  runExpression(): ClickHouseExpression {
    const root = this.parseExpressionMaybeAliased(true);
    this.finish();
    return root;
  }

  runFromClause(): ClickHouseRelation {
    const root = this.parseFrom();
    this.finish();
    return root;
  }

  runRelation(): ClickHouseRelation {
    const root = this.parseTableReference(true);
    const join = this.start();
    if (
      this.kind() === T.Comma ||
      this.isArrayJoinStart() ||
      this.tryParseJoinOperator() !== undefined
    ) {
      throw new ParseFailure('a table reference holds no join', join);
    }
    this.finish();
    return root;
  }

  runSortItem(): ClickHouseSort {
    const root = this.parseSortItem();
    this.finish();
    return root;
  }

  runGroupingElement(): ClickHouseGroupingElement {
    const root = this.parseGroupingElement();
    this.finish();
    return root;
  }

  runName(): ClickHouseIdentifier {
    const root =
      this.kind() === T.OpeningCurlyBrace
        ? this.parseIdentifierStartingWithParam(this.start())
        : this.parseIdentifier();
    this.finish();
    return root;
  }

  /** Parses one type name and rejects trailing input. */
  runTypeName(): string {
    if (!this.isName()) {
      this.fail('expected a type name');
    }
    const type = this.parseTypeName();
    if (!this.atEnd()) {
      this.fail('unexpected trailing input');
    }
    return type;
  }

  /** Trailing semicolons are permitted; anything else is an error. */
  private finish(): void {
    while (this.kind() === T.Semicolon) {
      this.advance();
    }
    if (!this.atEnd()) {
      this.fail('unexpected trailing input');
    }
  }
}

type JoinNodeBody = Extract<ClickHouseNode, { join: unknown }>['join'];
type JoinOperator = Pick<JoinNodeBody, 'kind' | 'strictness' | 'locality' | 'natural'>;

const JOIN_DIRECTIONS: readonly (readonly [string, JoinNodeBody['kind']])[] = [
  ['LEFT', 'left'],
  ['RIGHT', 'right'],
  ['FULL', 'full'],
  ['INNER', 'inner'],
  ['CROSS', 'cross'],
  ['PASTE', 'paste'],
];

const TRIM_WORDS: ReadonlySet<string> = new Set(Object.keys(TRIM_FUNCTIONS));

/** Records `node` by kind while node accounting is enabled. */
function astNode<N extends ClickHouseNode>(node: N): N {
  nodeAccounting?.recordAstNode(kindOf(node));
  return node;
}

/** Returns the tree that `run` parses from `sql`, or the fields of its syntax error. */
function syntaxOf<Tree>(sql: string, run: () => Tree): SyntaxTree<Tree> {
  try {
    return { tree: run() };
  } catch (error) {
    if (error instanceof ParseFailure) {
      return { failure: { reason: error.reason, source: sql, offset: error.offset } };
    }
    throw error;
  }
}

function treeOrThrow<Tree>(syntax: SyntaxTree<Tree>): Tree {
  if ('failure' in syntax) {
    throw SQLParseError.from(syntax.failure);
  }
  return syntax.tree;
}

/** Parses one ClickHouse `SELECT` statement, returning the fields of a syntax error. */
export function parseStatementSyntax(
  sql: string,
  options: ParseOptions = {},
): SyntaxTree<ClickHouseQueryExpression> {
  nodeAccounting?.recordParse('statement', sql);
  return syntaxOf(sql, () =>
    measureQueryParse('statement', () => new Parser(sql, options).runQuery()),
  );
}

/**
 * Parses one expression, as written in a select list, returning the fields of
 * a syntax error. An alias is allowed.
 */
export function parseExpressionSyntax(
  sql: string,
  options: ParseOptions = {},
): SyntaxTree<ClickHouseExpression> {
  nodeAccounting?.recordParse('expression', sql);
  return syntaxOf(sql, () =>
    measureQueryParse('expression', () => new Parser(sql, options).runExpression()),
  );
}

/**
 * Parses one table reference without an alias, returning the fields of a
 * syntax error: a table, a table function, or a parenthesised query, with
 * `FINAL` and `SAMPLE`.
 */
export function parseRelationSyntax(
  sql: string,
  options: ParseOptions = {},
): SyntaxTree<ClickHouseRelation> {
  nodeAccounting?.recordParse('relation', sql);
  return syntaxOf(sql, () =>
    measureQueryParse('relation', () => new Parser(sql, options).runRelation()),
  );
}

/**
 * Parses what may follow `FROM`, returning the fields of a syntax error: a
 * table, a table function, a derived table, each with an alias, or a chain
 * of joins.
 */
export function parseFromClauseSyntax(
  sql: string,
  options: ParseOptions = {},
): SyntaxTree<ClickHouseRelation> {
  nodeAccounting?.recordParse('from_clause', sql);
  return syntaxOf(sql, () =>
    measureQueryParse('from_clause', () => new Parser(sql, options).runFromClause()),
  );
}

/** Parses one `ORDER BY` item, returning the fields of a syntax error. */
export function parseSortItemSyntax(
  sql: string,
  options: ParseOptions = {},
): SyntaxTree<ClickHouseSort> {
  nodeAccounting?.recordParse('sort_item', sql);
  return syntaxOf(sql, () =>
    measureQueryParse('sort_item', () => new Parser(sql, options).runSortItem()),
  );
}

/** Parses one `GROUP BY` element, returning the fields of a syntax error. */
export function parseGroupingElementSyntax(
  sql: string,
  options: ParseOptions = {},
): SyntaxTree<ClickHouseGroupingElement> {
  nodeAccounting?.recordParse('grouping_element', sql);
  return syntaxOf(sql, () =>
    measureQueryParse('grouping_element', () => new Parser(sql, options).runGroupingElement()),
  );
}

/**
 * Parses a name, such as `db.events` or `{table:Identifier}`, returning the
 * fields of a syntax error.
 */
export function parseNameSyntax(
  sql: string,
  options: ParseOptions = {},
): SyntaxTree<ClickHouseIdentifier> {
  nodeAccounting?.recordParse('name', sql);
  return syntaxOf(sql, () => measureQueryParse('name', () => new Parser(sql, options).runName()));
}

/**
 * Parses a data type as a column declares it, such as
 * `Map(LowCardinality(String), String)`, returning the type's text or the
 * fields of a syntax error. The parse reads the syntax only: a type name
 * that ClickHouse does not have parses too.
 */
export function parseTypeNameSyntax(sql: string, options: ParseOptions = {}): SyntaxTree<string> {
  return syntaxOf(sql, () => new Parser(sql, options).runTypeName());
}

/**
 * Parse one ClickHouse `SELECT` statement. Throws {@link SQLParseError} on
 * anything it cannot consume completely.
 */
export function parse(sql: string, options: ParseOptions = {}): ClickHouseQueryExpression {
  return treeOrThrow(parseStatementSyntax(sql, options));
}

/**
 * Parse one expression, as written in a select list: an alias is allowed.
 * Throws {@link SQLParseError} on anything it cannot consume completely.
 */
export function parseExpression(sql: string, options: ParseOptions = {}): ClickHouseExpression {
  return treeOrThrow(parseExpressionSyntax(sql, options));
}

/**
 * Parse what may follow `FROM`: a table, a table function, a derived table,
 * or a chain of joins. Throws {@link SQLParseError} on anything it cannot
 * consume completely.
 */
export function parseFromClause(sql: string, options: ParseOptions = {}): ClickHouseRelation {
  return treeOrThrow(parseFromClauseSyntax(sql, options));
}

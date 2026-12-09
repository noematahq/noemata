import { T } from '@noemata/clickhouse-sql/artifacts/tokens.ts';
import { isSignificant, tokenize } from '@noemata/clickhouse-sql/lexer.ts';
import { decodeQuotedIdentifier, stringTextValue } from '@noemata/clickhouse-sql/text.ts';

/** The parts of a table's `system.tables.engine_full` that a declaration is compared with. */
export interface EngineFull {
  /**
   * The engine's arguments without the path and replica name of a
   * `Replicated*` or `Shared*` engine: the version and deletion columns of a
   * `ReplacingMergeTree`, as column names.
   */
  arguments: readonly string[];
  /** The `TTL` clause without its keyword, or `null` for a table without one. */
  ttl: string | null;
  /** The values of the `SETTINGS` clause by setting name; a string value is unquoted. */
  settings: ReadonlyMap<string, string>;
}

/** The keywords that start a clause after the engine, by first word. */
const CLAUSES: ReadonlyMap<string, string | null> = new Map([
  ['PARTITION', 'BY'],
  ['PRIMARY', 'KEY'],
  ['ORDER', 'BY'],
  ['SAMPLE', 'BY'],
  ['TTL', null],
  ['SETTINGS', null],
]);

const OPENING: ReadonlySet<number> = new Set([
  T.OpeningRoundBracket,
  T.OpeningSquareBracket,
  T.OpeningCurlyBrace,
]);
const CLOSING: ReadonlySet<number> = new Set([
  T.ClosingRoundBracket,
  T.ClosingSquareBracket,
  T.ClosingCurlyBrace,
]);

interface Token {
  kind: number;
  start: number;
  end: number;
  /** The bracket depth before the token. */
  depth: number;
}

/**
 * Reads the engine arguments, the `TTL` clause, and the `SETTINGS` clause of
 * `engineFull`, such as `ReplicatedMergeTree('/clickhouse/tables/{uuid}/{shard}',
 * '{replica}') ORDER BY t TTL t + toIntervalDay(7) SETTINGS index_granularity = 8192`.
 */
export function parseEngineFull(engineFull: string): EngineFull {
  const tokens = significantTokens(engineFull);
  const text = (token: Token) => engineFull.slice(token.start, token.end);
  // The clauses start at the keywords outside brackets, after the engine and its arguments.
  const clauses: { keyword: string; at: number; from: number; to: number }[] = [];
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.depth !== 0 || token.kind !== T.BareWord) {
      continue;
    }
    const keyword = text(token).toUpperCase();
    const second = CLAUSES.get(keyword);
    if (second === undefined) {
      continue;
    }
    const next = tokens[i + 1];
    if (second !== null && (next === undefined || text(next).toUpperCase() !== second)) {
      continue;
    }
    const last = clauses.at(-1);
    if (last !== undefined) {
      last.to = i;
    }
    clauses.push({ keyword, at: i, from: i + (second === null ? 1 : 2), to: tokens.length });
  }
  const span = (from: number, to: number): string =>
    from >= to ? '' : engineFull.slice(tokens[from]!.start, tokens[to - 1]!.end);
  const ttl = clauses.find(({ keyword }) => keyword === 'TTL');
  const settings = clauses.find(({ keyword }) => keyword === 'SETTINGS');
  return {
    arguments: engineArguments(tokens.slice(1, clauses[0]?.at ?? tokens.length), text),
    ttl: ttl === undefined ? null : span(ttl.from, ttl.to),
    settings:
      settings === undefined
        ? new Map()
        : settingValues(tokens.slice(settings.from, settings.to), text),
  };
}

function significantTokens(sql: string): Token[] {
  const stream = tokenize(sql);
  const tokens: Token[] = [];
  let depth = 0;
  for (let i = 0; i < stream.count; i++) {
    const kind = stream.kinds[i]!;
    if (kind === T.EndOfStream) {
      break;
    }
    if (!isSignificant(kind)) {
      continue;
    }
    if (CLOSING.has(kind)) {
      depth--;
    }
    tokens.push({ kind, start: stream.starts[i]!, end: stream.ends[i]!, depth });
    if (OPENING.has(kind)) {
      depth++;
    }
  }
  return tokens;
}

/**
 * The engine's arguments from the tokens after its name. A string literal
 * argument is a path or replica name, which a `Replicated*` or `Shared*`
 * engine generates for each table.
 */
function engineArguments(tokens: readonly Token[], text: (token: Token) => string): string[] {
  const names: string[] = [];
  for (const token of tokens) {
    if (token.depth !== 1) {
      continue;
    }
    if (token.kind === T.BareWord) {
      names.push(text(token));
    } else if (token.kind === T.QuotedIdentifier) {
      names.push(decodeQuotedIdentifier(text(token)));
    }
  }
  return names;
}

/** The `name = value` pairs of a `SETTINGS` clause. */
function settingValues(
  tokens: readonly Token[],
  text: (token: Token) => string,
): Map<string, string> {
  const settings = new Map<string, string>();
  for (let i = 0; i + 2 < tokens.length; i++) {
    const [name, equals, value] = [tokens[i]!, tokens[i + 1]!, tokens[i + 2]!];
    if (name.depth !== 0 || name.kind !== T.BareWord || equals.kind !== T.Equals) {
      continue;
    }
    // A negative number is a minus token and a number token.
    const negative = value.kind === T.Minus && tokens[i + 3] !== undefined;
    const literal = negative ? tokens[i + 3]! : value;
    settings.set(
      text(name),
      literal.kind === T.StringLiteral
        ? stringTextValue(text(literal))
        : `${negative ? '-' : ''}${text(literal)}`,
    );
  }
  return settings;
}

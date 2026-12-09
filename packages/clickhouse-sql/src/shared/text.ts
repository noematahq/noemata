import type {
  ClickHouseIdentifier,
  ClickHouseIdentifierPart,
  ClickHouseStringNode,
} from './ast.ts';

/**
 * Text encoding and decoding for the pieces of SQL the AST keeps as text:
 * string literals, quoted identifiers, and the names the printer must quote.
 *
 * @module
 */

const IDENTIFIER_SHAPE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Words the printer quotes when they name a column, alias or table, because
 * the parser reads them as syntax in those positions. Wider than ClickHouse's
 * own quoting set; quoting a name that needed no quotes changes nothing.
 */
const RESERVED_WORDS: ReadonlySet<string> = new Set([
  'ALL',
  'AND',
  'ANTI',
  'ANY',
  'APPLY',
  'ARRAY',
  'AS',
  'ASOF',
  'BETWEEN',
  'BY',
  'CASE',
  'CROSS',
  'DISTINCT',
  'ELSE',
  'END',
  'EXCEPT',
  'EXISTS',
  'FETCH',
  'FILTER',
  'FINAL',
  'FORMAT',
  'FROM',
  'FULL',
  'GLOBAL',
  'GROUP',
  'HAVING',
  'ILIKE',
  'IN',
  'INNER',
  'INTERPOLATE',
  'INTERSECT',
  'INTERVAL',
  'INTO',
  'IS',
  'JOIN',
  'LEFT',
  'LIKE',
  'LIMIT',
  'NOT',
  'NULL',
  'OFFSET',
  'ON',
  'OR',
  'ORDER',
  'OUTER',
  'OVER',
  'PASTE',
  'PREWHERE',
  'QUALIFY',
  'REPLACE',
  'RIGHT',
  'SAMPLE',
  'SELECT',
  'SEMI',
  'SETTINGS',
  'THEN',
  'UNION',
  'USING',
  'WHEN',
  'WHERE',
  'WINDOW',
  'WITH',
]);

/** Backtick-quote a name unless it is identifier-shaped and not reserved. */
export function quoteIdentifierIfNeeded(name: string): string {
  if (IDENTIFIER_SHAPE.test(name) && !RESERVED_WORDS.has(name.toUpperCase())) {
    return name;
  }
  return quoteIdentifier(name);
}

/** Backtick-quote a name, escaping backslashes and backticks. */
export function quoteIdentifier(name: string): string {
  return `\`${name.replace(/\\/g, '\\\\').replace(/`/g, '\\`')}\``;
}

/**
 * Print one part of a dotted name. The JSON subcolumn markers (`x.:Type`,
 * `x.^path`, `x.@meta`) stay in front of the quoting.
 */
export function printIdentifierPart(part: ClickHouseIdentifierPart): string {
  if (typeof part !== 'string') {
    return `{${part.name}:${part.type}}`;
  }
  if (part.endsWith('[]')) {
    return `${printIdentifierPart(part.slice(0, -2))}[]`;
  }
  const marker = part.charAt(0);
  if ((marker === ':' || marker === '^' || marker === '@') && part.length > 1) {
    return marker + quoteIdentifierIfNeeded(part.slice(1));
  }
  return quoteIdentifierIfNeeded(part);
}

/**
 * The dotted text of a name whose parts are all plain, or `undefined` when a
 * part is a query parameter.
 */
export function identifierName(identifier: ClickHouseIdentifier): string | undefined {
  const names: string[] = [];
  for (const part of identifier.parts) {
    if (typeof part !== 'string') {
      return undefined;
    }
    names.push(part);
  }
  return names.join('.');
}

/**
 * Decode a quoted identifier token — `"a b"`, `` `a``b` `` — to its name.
 * A doubled closing quote and a backslash both escape.
 */
export function decodeQuotedIdentifier(token: string): string {
  const quote = token.charAt(0);
  const body = token.slice(1, -1);
  if (quote === '\u201c') {
    // The curly-quote form has no escape rules.
    return body;
  }
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body.charAt(i);
    if (c === quote && body.charAt(i + 1) === quote) {
      out += quote;
      i++;
    } else if (c === '\\' && i + 1 < body.length) {
      out += decodeEscape(body, i + 1);
      i += escapeLength(body, i + 1);
    } else {
      out += c;
    }
  }
  return out;
}

/**
 * Decode a string literal token to its value, following ClickHouse's rules:
 * the SQL-standard doubled quote, C escapes, `\xHH`, `\N` as the empty string,
 * and an unknown escape kept with its backslash so `'100\%'` stays a literal
 * percent in a `LIKE` pattern. Heredocs (`$tag$ … $tag$`) and hex or binary
 * strings (`x'0A'`) are returned as their raw body.
 */
export function stringValue(node: ClickHouseStringNode): string {
  return stringTextValue(node.string.text);
}

/** The value of the string literal token `text`; see {@link stringValue}. */
export function stringTextValue(text: string): string {
  const first = text.charAt(0);
  if (first === '$') {
    const tagEnd = text.indexOf('$', 1);
    return text.slice(tagEnd + 1, text.length - (tagEnd + 1));
  }
  if (first !== "'" && first !== '\u2018') {
    // x'…' and b'…'
    return text.slice(2, -1);
  }
  if (first === '\u2018') {
    return text.slice(1, -1);
  }
  const body = text.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body.charAt(i);
    if (c === "'" && body.charAt(i + 1) === "'") {
      out += "'";
      i++;
    } else if (c === '\\' && i + 1 < body.length) {
      out += decodeEscape(body, i + 1);
      i += escapeLength(body, i + 1);
    } else {
      out += c;
    }
  }
  return out;
}

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  a: '\x07',
  b: '\b',
  e: '\x1b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '0': '\0',
  '\\': '\\',
  "'": "'",
  '"': '"',
  '`': '`',
};

function decodeEscape(body: string, at: number): string {
  const c = body.charAt(at);
  if (c === 'x' && /^[0-9A-Fa-f]{2}/.test(body.slice(at + 1, at + 3))) {
    return String.fromCharCode(parseInt(body.slice(at + 1, at + 3), 16));
  }
  if (c === 'N') {
    return '';
  }
  const simple = SIMPLE_ESCAPES[c];
  return simple !== undefined ? simple : `\\${c}`;
}

function escapeLength(body: string, at: number): number {
  return body.charAt(at) === 'x' && /^[0-9A-Fa-f]{2}/.test(body.slice(at + 1, at + 3)) ? 3 : 1;
}

/** Encode a value as a single-quoted string literal. */
export function quoteString(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

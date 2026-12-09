/**
 * The parser behind the `json_document` instruction. Its rules are listed on
 * that instruction in `@noemata/sql/plan/query_plan.ts`.
 *
 * Parsed nodes are plain data and survive `structuredClone`.
 *
 * @module
 */

/** An object's members in document order. Duplicate keys are kept. */
export interface JSONObjectNode {
  keys: string[];
  values: JSONNode[];
}

/**
 * A parsed JSON value.
 *
 * - `bigint` is a number written without a fraction or exponent that fits
 *   `Int64` or `UInt64`.
 * - `number` is a number written with a fraction or an exponent.
 * - `string` is a JSON string, or the digits of an integer outside the 64-bit
 *   range.
 */
export type JSONNode = null | boolean | bigint | number | string | JSONNode[] | JSONObjectNode;

/** The greatest depth a value may have, where the document's root value has depth 1. */
const MAX_DEPTH = 1024;

const INT64_MIN = -(2n ** 63n);
const UINT64_MAX = 2n ** 64n - 1n;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Returns whether `node` is an object node. */
export function isJSONObjectNode(node: JSONNode): node is JSONObjectNode {
  return typeof node === 'object' && node !== null && !Array.isArray(node);
}

/**
 * Parses `text` as one JSON document, or returns `undefined` when the text
 * is not a document under the `json_document` rules.
 */
export function parseJSONDocument(text: string): JSONNode | undefined {
  let position = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let depth = 0;
  let valid = true;

  function fail(): null {
    valid = false;
    return null;
  }

  function skipWhitespace(): void {
    for (;;) {
      const code = text.charCodeAt(position);
      if (code !== 0x20 && code !== 0x0a && code !== 0x0d && code !== 0x09) {
        return;
      }
      position++;
    }
  }

  function parseLiteral(literal: string, value: JSONNode): JSONNode {
    if (!text.startsWith(literal, position)) {
      return fail();
    }
    position += literal.length;
    return value;
  }

  /** Reads four hexadecimal digits as a UTF-16 code unit, or returns -1. */
  function parseCodeUnit(): number {
    let unit = 0;
    for (let i = 0; i < 4; i++) {
      const code = text.charCodeAt(position++);
      let digit: number;
      if (isDigit(code)) {
        digit = code - 0x30;
      } else if (code >= 0x61 && code <= 0x66) {
        digit = code - 0x57;
      } else if (code >= 0x41 && code <= 0x46) {
        digit = code - 0x37;
      } else {
        return -1;
      }
      unit = unit * 16 + digit;
    }
    return unit;
  }

  /** Reads the escape after a backslash, or returns `undefined` if it is invalid. */
  function parseEscape(): string | undefined {
    switch (text.charCodeAt(position++)) {
      case QUOTE:
        return '"';
      case BACKSLASH:
        return '\\';
      case 0x2f:
        return '/';
      case 0x62:
        return '\b';
      case 0x66:
        return '\f';
      case 0x6e:
        return '\n';
      case 0x72:
        return '\r';
      case 0x74:
        return '\t';
      case 0x75: {
        const unit = parseCodeUnit();
        if (unit < 0 || isLowSurrogate(unit)) {
          return undefined;
        }
        if (!isHighSurrogate(unit)) {
          return String.fromCharCode(unit);
        }
        if (text.charCodeAt(position) !== BACKSLASH || text.charCodeAt(position + 1) !== 0x75) {
          return undefined;
        }
        position += 2;
        const low = parseCodeUnit();
        return isLowSurrogate(low) ? String.fromCharCode(unit, low) : undefined;
      }
      default:
        return undefined;
    }
  }

  /** Reads a string, or returns `null` after marking the document invalid. */
  function parseString(): string | null {
    position++;
    let start = position;
    let value = '';
    for (;;) {
      const code = text.charCodeAt(position);
      if (code === QUOTE) {
        value += text.slice(start, position);
        position++;
        return value;
      }
      if (code === BACKSLASH) {
        value += text.slice(start, position);
        position++;
        const escaped = parseEscape();
        if (escaped === undefined) {
          return fail();
        }
        value += escaped;
        start = position;
      } else if (isHighSurrogate(code) && isLowSurrogate(text.charCodeAt(position + 1))) {
        position += 2;
      } else if (!(code >= 0x20) || isHighSurrogate(code) || isLowSurrogate(code)) {
        // Reject control characters, the end of the text, and unpaired surrogates.
        return fail();
      } else {
        position++;
      }
    }
  }

  function skipDigits(): boolean {
    const start = position;
    while (isDigit(text.charCodeAt(position))) {
      position++;
    }
    return position > start;
  }

  function parseNumber(): JSONNode {
    const start = position;
    if (text.charCodeAt(position) === 0x2d) {
      position++;
    }
    if (text.charCodeAt(position) === 0x30) {
      position++;
    } else if (!skipDigits()) {
      return fail();
    }
    let integer = true;
    if (text.charCodeAt(position) === 0x2e) {
      position++;
      integer = false;
      if (!skipDigits()) {
        return fail();
      }
    }
    const exponent = text.charCodeAt(position);
    if (exponent === 0x65 || exponent === 0x45) {
      position++;
      integer = false;
      const sign = text.charCodeAt(position);
      if (sign === 0x2b || sign === 0x2d) {
        position++;
      }
      if (!skipDigits()) {
        return fail();
      }
    }
    const literal = text.slice(start, position);
    if (!integer) {
      const value = Number(literal);
      return Number.isFinite(value) ? value : fail();
    }
    const value = BigInt(literal);
    return value >= INT64_MIN && value <= UINT64_MAX ? value : literal;
  }

  function parseArray(): JSONNode {
    position++;
    depth++;
    const items: JSONNode[] = [];
    skipWhitespace();
    if (text.charCodeAt(position) === 0x5d) {
      position++;
      depth--;
      return items;
    }
    for (;;) {
      const item = parseValue();
      if (!valid) {
        return null;
      }
      items.push(item);
      skipWhitespace();
      const code = text.charCodeAt(position++);
      if (code === 0x5d) {
        depth--;
        return items;
      }
      if (code !== 0x2c) {
        return fail();
      }
    }
  }

  function parseObject(): JSONNode {
    position++;
    depth++;
    const node: JSONObjectNode = { keys: [], values: [] };
    skipWhitespace();
    if (text.charCodeAt(position) === 0x7d) {
      position++;
      depth--;
      return node;
    }
    for (;;) {
      skipWhitespace();
      if (text.charCodeAt(position) !== QUOTE) {
        return fail();
      }
      const key = parseString();
      skipWhitespace();
      if (key === null || text.charCodeAt(position++) !== 0x3a) {
        return fail();
      }
      const value = parseValue();
      if (!valid) {
        return null;
      }
      node.keys.push(key);
      node.values.push(value);
      skipWhitespace();
      const code = text.charCodeAt(position++);
      if (code === 0x7d) {
        depth--;
        return node;
      }
      if (code !== 0x2c) {
        return fail();
      }
    }
  }

  function parseValue(): JSONNode {
    // A value's depth is the number of arrays and objects around it, plus one.
    if (depth >= MAX_DEPTH) {
      return fail();
    }
    skipWhitespace();
    switch (text.charCodeAt(position)) {
      case 0x7b:
        return parseObject();
      case 0x5b:
        return parseArray();
      case QUOTE:
        return parseString();
      case 0x74:
        return parseLiteral('true', true);
      case 0x66:
        return parseLiteral('false', false);
      case 0x6e:
        return parseLiteral('null', null);
      default:
        return parseNumber();
    }
  }

  const root = parseValue();
  skipWhitespace();
  return valid && position === text.length ? root : undefined;
}

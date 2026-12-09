import { T, T_END_OF_STREAM } from '../../artifacts/tokens.ts';

/**
 * Lexer ported from ClickHouse's `src/Parsers/Lexer.cpp` at the pinned version
 * (Copyright 2016-2026 ClickHouse, Inc., Apache License 2.0; translated to
 * TypeScript and modified).
 * Offsets and `max_query_size` use UTF-16 code units. Token kinds, boundaries,
 * and error tokens are checked against ClickHouse's `tokenizeQuery`.
 *
 * @module
 */

/** Character codes, named as in `Lexer.cpp`. Plain consts: the repo forbids `enum`. */
const CH_TAB = 9;
const CH_LF = 10;
const CH_VT = 11;
const CH_FF = 12;
const CH_CR = 13;
const CH_SPACE = 32;
const CH_BANG = 33;
const CH_DOUBLEQUOTE = 34;
const CH_HASH = 35;
const CH_DOLLAR = 36;
const CH_PERCENT = 37;
const CH_SINGLEQUOTE = 39;
const CH_LPAREN = 40;
const CH_RPAREN = 41;
const CH_STAR = 42;
const CH_PLUS = 43;
const CH_COMMA = 44;
const CH_MINUS = 45;
const CH_DOT = 46;
const CH_SLASH = 47;
const CH_ZERO = 48;
const CH_NINE = 57;
const CH_COLON = 58;
const CH_SEMICOLON = 59;
const CH_LESS = 60;
const CH_EQUALS = 61;
const CH_GREATER = 62;
const CH_QUESTION = 63;
const CH_AT = 64;
const CH_UPPERA = 65;
const CH_UPPERB = 66;
const CH_UPPERX = 88;
const CH_UPPERZ = 90;
const CH_LSQUARE = 91;
const CH_BACKSLASH = 92;
const CH_RSQUARE = 93;
const CH_CARET = 94;
const CH_UNDERSCORE = 95;
const CH_BACKTICK = 96;
const CH_LOWERA = 97;
const CH_LOWERB = 98;
const CH_LOWERE = 101;
const CH_LOWERG = 71;
const CH_LOWERP = 112;
const CH_LOWERX = 120;
const CH_LOWERZ = 122;
const CH_LCURLY = 123;
const CH_PIPE = 124;
const CH_RCURLY = 125;
const CH_TILDE = 126;

function isWhitespaceASCII(c: number): boolean {
  return c === CH_SPACE || c === CH_TAB || c === CH_LF || c === CH_CR || c === CH_FF || c === CH_VT;
}

function isDigit(c: number): boolean {
  return c >= CH_ZERO && c <= CH_NINE;
}

function isHexDigit(c: number): boolean {
  return isDigit(c) || (c >= 97 && c <= 102) || (c >= 65 && c <= 70);
}

/** ClickHouse's `isWordCharASCII`: letters, digits, underscore. `$` is handled separately. */
function isWordChar(c: number): boolean {
  return (
    isDigit(c) ||
    (c >= CH_UPPERA && c <= CH_UPPERZ) ||
    (c >= CH_LOWERA && c <= CH_LOWERZ) ||
    c === CH_UNDERSCORE
  );
}

/** Two-byte Unicode whitespace accepted by ClickHouse: NEL and NBSP. */
function isWhitespaceUnicode2(c: number): boolean {
  return c === 0x0085 || c === 0x00a0;
}

/**
 * Three-byte forms: the Mongolian vowel separator, the general-punctuation
 * spaces and separators, the zero-width marks, and the CJK/BOM spaces.
 *
 * ClickHouse's `pos + 2 < end` guard on these is an in-bounds check on the
 * three bytes, which a UTF-16 code unit satisfies by existing — so there is no
 * extra bounds condition to reproduce here.
 */
function isWhitespaceUnicode3(c: number): boolean {
  return (
    c === 0x180e ||
    (c >= 0x2000 && c <= 0x200a) ||
    (c >= 0x200b && c <= 0x200d) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x2060 ||
    c === 0x3000 ||
    c === 0xfeff
  );
}

/** Token stream stored in parallel arrays for kinds, starts, and ends. */
export interface TokenStream {
  /** ClickHouse `TokenType` ordinals — compare against `T`. */
  kinds: Uint8Array;
  /** Inclusive start offset, in UTF-16 code units. */
  starts: Uint32Array;
  /** Exclusive end offset, in UTF-16 code units. */
  ends: Uint32Array;
  count: number;
}

/** Is this token neither whitespace nor a comment? Mirrors `Token::isSignificant`. */
export function isSignificant(kind: number): boolean {
  return kind !== T.Whitespace && kind !== T.Comment;
}

/** Is this token one of the lexer's error kinds? Mirrors `clickhouse_lexer_token_is_error`. */
export function isErrorToken(kind: number): boolean {
  return kind > T_END_OF_STREAM;
}

export interface TokenizeOptions {
  /**
   * Reject tokens extending past this many code units, as
   * `ErrorMaxQuerySizeExceeded`. Zero disables the check, as in ClickHouse.
   */
  maxQuerySize?: number;
  /** Initial token-buffer capacity. */
  initialCapacity?: number;
}

/** Tokenizes ClickHouse SQL into token kinds and source offsets. Malformed input produces error tokens. */
export function tokenize(sql: string, options: TokenizeOptions = {}): TokenStream {
  const end = sql.length;
  const maxQuerySize = options.maxQuerySize ?? 0;

  let capacity = options.initialCapacity ?? Math.max(16, (end / 4) | 0);
  let kinds = new Uint8Array(capacity);
  let starts = new Uint32Array(capacity);
  let ends = new Uint32Array(capacity);
  let count = 0;

  let pos = 0;
  // ClickHouse tracks the previous *significant* token to disambiguate `.`
  // (tuple access against a decimal point) and digits after a dot.
  let prevSignificant = -1;

  const push = (kind: number, start: number, stop: number): void => {
    if (count === capacity) {
      capacity *= 2;
      const nk = new Uint8Array(capacity);
      nk.set(kinds);
      kinds = nk;
      const ns = new Uint32Array(capacity);
      ns.set(starts);
      starts = ns;
      const ne = new Uint32Array(capacity);
      ne.set(ends);
      ends = ne;
    }
    let effective = kind;
    if (maxQuerySize !== 0 && stop > maxQuerySize) {
      effective = T.ErrorMaxQuerySizeExceeded;
    }
    kinds[count] = effective;
    starts[count] = start;
    ends[count] = stop;
    count++;
    if (isSignificant(effective)) {
      prevSignificant = effective;
    }
  };

  /**
   * `'…'`, `"…"` and `` `…` ``: doubled quotes escape, and a backslash escapes
   * the next code unit. Returns the error kind unterminated.
   */
  const quotedString = (quote: number, success: number, error: number): void => {
    const begin = pos;
    pos++;
    for (;;) {
      while (pos < end) {
        const c = sql.charCodeAt(pos);
        if (c === quote || c === CH_BACKSLASH) {
          break;
        }
        pos++;
      }
      if (pos >= end) {
        pos = end;
        push(error, begin, end);
        return;
      }
      if (sql.charCodeAt(pos) === quote) {
        pos++;
        if (pos < end && sql.charCodeAt(pos) === quote) {
          pos++;
          continue;
        }
        push(success, begin, pos);
        return;
      }
      // backslash
      pos++;
      if (pos >= end) {
        push(error, begin, end);
        return;
      }
      pos++;
    }
  };

  /** `‘…’` / `“…”` — the curly-quote forms, which have no escape rules. */
  const quotedStringUnicode = (closer: number, success: number, error: number): void => {
    const begin = pos;
    pos++;
    while (pos < end) {
      if (sql.charCodeAt(pos) === closer) {
        pos++;
        push(success, begin, pos);
        return;
      }
      pos++;
    }
    push(error, begin, end);
  };

  /** `x'0AF'` / `b'0101'`. `pos` is on the prefix letter, `pos + 1` is the quote. */
  const quotedHexOrBinString = (): void => {
    const begin = pos;
    const c = sql.charCodeAt(pos);
    const hex = c === CH_LOWERX || c === CH_UPPERX;
    pos += 2;
    if (hex) {
      while (pos < end && isHexDigit(sql.charCodeAt(pos))) {
        pos++;
      }
    } else {
      while (pos < end) {
        const d = sql.charCodeAt(pos);
        if (d !== CH_ZERO && d !== CH_ZERO + 1) {
          break;
        }
        pos++;
      }
    }
    if (pos >= end || sql.charCodeAt(pos) !== CH_SINGLEQUOTE) {
      pos = end;
      push(T.ErrorSingleQuoteIsNotClosed, begin, end);
      return;
    }
    pos++;
    push(T.StringLiteral, begin, pos);
  };

  const commentUntilEndOfLine = (begin: number): void => {
    while (pos < end && sql.charCodeAt(pos) !== CH_LF) {
      pos++;
    }
    push(T.Comment, begin, pos);
  };

  /**
   * `1_000_000`. Mirrors `isNumberSeparator`: an underscore counts only
   * between two digits, never opening a block and never trailing.
   */
  const isNumberSeparator = (startOfBlock: boolean, hex: boolean): boolean => {
    if (sql.charCodeAt(pos) !== CH_UNDERSCORE) {
      return false;
    }
    if (startOfBlock) {
      return false;
    }
    if (pos + 1 >= end) {
      return false;
    }
    const next = sql.charCodeAt(pos + 1);
    return hex ? isHexDigit(next) : isDigit(next);
  };

  while (pos < end) {
    const begin = pos;
    const c = sql.charCodeAt(pos);

    if (isWhitespaceASCII(c)) {
      pos++;
      while (pos < end && isWhitespaceASCII(sql.charCodeAt(pos))) {
        pos++;
      }
      push(T.Whitespace, begin, pos);
      continue;
    }

    if (isDigit(c)) {
      if (prevSignificant === T.Dot) {
        // Chained tuple access (`x.1.1`) — only a plain integer here.
        pos++;
        while (pos < end && (isDigit(sql.charCodeAt(pos)) || isNumberSeparator(false, false))) {
          pos++;
        }
      } else {
        let startOfBlock = false;
        let hex = false;
        if (pos + 2 < end && c === CH_ZERO) {
          const marker = sql.charCodeAt(pos + 1);
          const after = sql.charCodeAt(pos + 2);
          let valid = false;
          if (marker === CH_LOWERX || marker === CH_UPPERX) {
            if (isHexDigit(after)) {
              hex = true;
              valid = true;
            }
          } else if (marker === CH_LOWERB || marker === CH_UPPERB) {
            valid = after === CH_ZERO || after === CH_ZERO + 1;
          }
          if (valid) {
            pos += 2;
            startOfBlock = true;
          } else {
            pos++;
          }
        } else {
          pos++;
        }

        while (
          pos < end &&
          ((hex ? isHexDigit(sql.charCodeAt(pos)) : isDigit(sql.charCodeAt(pos))) ||
            isNumberSeparator(startOfBlock, hex))
        ) {
          pos++;
          startOfBlock = false;
        }

        if (pos < end && sql.charCodeAt(pos) === CH_DOT) {
          startOfBlock = true;
          pos++;
          while (
            pos < end &&
            ((hex ? isHexDigit(sql.charCodeAt(pos)) : isDigit(sql.charCodeAt(pos))) ||
              isNumberSeparator(startOfBlock, hex))
          ) {
            pos++;
            startOfBlock = false;
          }
        }

        if (pos + 1 < end) {
          const e = sql.charCodeAt(pos);
          const isExponent = hex
            ? e === CH_LOWERP || e === CH_LOWERP - 32
            : e === CH_LOWERE || e === CH_LOWERE - 32;
          if (isExponent) {
            startOfBlock = true;
            pos++;
            if (pos + 1 < end) {
              const sign = sql.charCodeAt(pos);
              if (sign === CH_MINUS || sign === CH_PLUS) {
                pos++;
              }
            }
            while (
              pos < end &&
              (isDigit(sql.charCodeAt(pos)) || isNumberSeparator(startOfBlock, false))
            ) {
              pos++;
              startOfBlock = false;
            }
          }
        }
      }

      // `1identifier` is a bare word; `1e_` and friends are a wrong number.
      if (pos < end && isWordChar(sql.charCodeAt(pos))) {
        pos++;
        while (pos < end && isWordChar(sql.charCodeAt(pos))) {
          pos++;
        }
        let wordLike = true;
        for (let i = begin; i < pos; i++) {
          const w = sql.charCodeAt(i);
          if (!isWordChar(w) && w !== CH_DOLLAR) {
            wordLike = false;
            break;
          }
        }
        push(wordLike ? T.BareWord : T.ErrorWrongNumber, begin, pos);
        continue;
      }

      push(T.Number, begin, pos);
      continue;
    }

    switch (c) {
      case CH_SINGLEQUOTE:
        quotedString(CH_SINGLEQUOTE, T.StringLiteral, T.ErrorSingleQuoteIsNotClosed);
        continue;
      case CH_DOUBLEQUOTE:
        quotedString(CH_DOUBLEQUOTE, T.QuotedIdentifier, T.ErrorDoubleQuoteIsNotClosed);
        continue;
      case CH_BACKTICK:
        quotedString(CH_BACKTICK, T.QuotedIdentifier, T.ErrorBackQuoteIsNotClosed);
        continue;
      case CH_LPAREN:
        pos++;
        push(T.OpeningRoundBracket, begin, pos);
        continue;
      case CH_RPAREN:
        pos++;
        push(T.ClosingRoundBracket, begin, pos);
        continue;
      case CH_LSQUARE:
        pos++;
        push(T.OpeningSquareBracket, begin, pos);
        continue;
      case CH_RSQUARE:
        pos++;
        push(T.ClosingSquareBracket, begin, pos);
        continue;
      case CH_LCURLY:
        pos++;
        push(T.OpeningCurlyBrace, begin, pos);
        continue;
      case CH_RCURLY:
        pos++;
        push(T.ClosingCurlyBrace, begin, pos);
        continue;
      case CH_COMMA:
        pos++;
        push(T.Comma, begin, pos);
        continue;
      case CH_SEMICOLON:
        pos++;
        push(T.Semicolon, begin, pos);
        continue;
      case CH_PLUS:
        pos++;
        push(T.Plus, begin, pos);
        continue;
      case CH_STAR:
        pos++;
        push(T.Asterisk, begin, pos);
        continue;
      case CH_PERCENT:
        pos++;
        push(T.Percent, begin, pos);
        continue;
      case CH_QUESTION:
        pos++;
        push(T.QuestionMark, begin, pos);
        continue;
      case CH_CARET:
        pos++;
        push(T.Caret, begin, pos);
        continue;
      default:
        break;
    }

    if (c === CH_DOT) {
      // A dot after something that can end an expression is tuple access;
      // otherwise it opens a decimal number.
      const nextIsDigit = pos + 1 < end && isDigit(sql.charCodeAt(pos + 1));
      if (
        pos > 0 &&
        (!nextIsDigit ||
          prevSignificant === T.ClosingRoundBracket ||
          prevSignificant === T.ClosingSquareBracket ||
          prevSignificant === T.BareWord ||
          prevSignificant === T.QuotedIdentifier ||
          prevSignificant === T.Number)
      ) {
        pos++;
        push(T.Dot, begin, pos);
        continue;
      }
      let startOfBlock = true;
      pos++;
      while (
        pos < end &&
        (isDigit(sql.charCodeAt(pos)) || isNumberSeparator(startOfBlock, false))
      ) {
        pos++;
        startOfBlock = false;
      }
      if (pos + 1 < end) {
        const e = sql.charCodeAt(pos);
        if (e === CH_LOWERE || e === CH_LOWERE - 32) {
          startOfBlock = true;
          pos++;
          if (pos + 1 < end) {
            const sign = sql.charCodeAt(pos);
            if (sign === CH_MINUS || sign === CH_PLUS) {
              pos++;
            }
          }
          while (
            pos < end &&
            (isDigit(sql.charCodeAt(pos)) || isNumberSeparator(startOfBlock, false))
          ) {
            pos++;
            startOfBlock = false;
          }
        }
      }
      push(T.Number, begin, pos);
      continue;
    }

    if (c === CH_MINUS) {
      pos++;
      if (pos < end) {
        const next = sql.charCodeAt(pos);
        if (next === CH_GREATER) {
          pos++;
          push(T.Arrow, begin, pos);
          continue;
        }
        if (next === CH_MINUS) {
          pos++;
          commentUntilEndOfLine(begin);
          continue;
        }
      }
      push(T.Minus, begin, pos);
      continue;
    }

    if (c === CH_SLASH) {
      pos++;
      if (pos < end) {
        const next = sql.charCodeAt(pos);
        if (next === CH_SLASH) {
          pos++;
          commentUntilEndOfLine(begin);
          continue;
        }
        if (next === CH_STAR) {
          pos++;
          // Nested block comments, per the SQL standard.
          let nesting = 1;
          while (pos + 2 <= end) {
            const a = sql.charCodeAt(pos);
            const b = sql.charCodeAt(pos + 1);
            if (a === CH_SLASH && b === CH_STAR) {
              pos += 2;
              nesting++;
            } else if (a === CH_STAR && b === CH_SLASH) {
              pos += 2;
              nesting--;
              if (nesting === 0) {
                push(T.Comment, begin, pos);
                break;
              }
            } else {
              pos++;
            }
          }
          if (nesting !== 0) {
            pos = end;
            push(T.ErrorMultilineCommentIsNotClosed, begin, pos);
          }
          continue;
        }
      }
      push(T.Slash, begin, pos);
      continue;
    }

    if (c === CH_HASH) {
      // A comment only when followed by a space or `!`; `#hello` is not one.
      pos++;
      if (pos < end) {
        const next = sql.charCodeAt(pos);
        if (next === CH_SPACE || next === CH_BANG) {
          commentUntilEndOfLine(begin);
          continue;
        }
      }
      push(T.Error, begin, pos);
      continue;
    }

    if (c === CH_EQUALS) {
      pos++;
      if (pos < end && sql.charCodeAt(pos) === CH_EQUALS) {
        pos++;
      }
      push(T.Equals, begin, pos);
      continue;
    }

    if (c === CH_BANG) {
      pos++;
      if (pos < end) {
        const next = sql.charCodeAt(pos);
        if (next === CH_EQUALS) {
          pos++;
          push(T.NotEquals, begin, pos);
          continue;
        }
        if (next === CH_TILDE) {
          pos++;
          if (pos < end && sql.charCodeAt(pos) === CH_STAR) {
            pos++;
            push(T.NotTildeAsterisk, begin, pos);
            continue;
          }
          push(T.NotTilde, begin, pos);
          continue;
        }
      }
      push(T.ErrorSingleExclamationMark, begin, pos);
      continue;
    }

    if (c === CH_TILDE) {
      pos++;
      if (pos < end && sql.charCodeAt(pos) === CH_STAR) {
        pos++;
        push(T.TildeAsterisk, begin, pos);
        continue;
      }
      push(T.Tilde, begin, pos);
      continue;
    }

    if (c === CH_LESS) {
      pos++;
      if (
        pos + 1 < end &&
        sql.charCodeAt(pos) === CH_EQUALS &&
        sql.charCodeAt(pos + 1) === CH_GREATER
      ) {
        pos += 2;
        push(T.Spaceship, begin, pos);
        continue;
      }
      if (pos < end) {
        const next = sql.charCodeAt(pos);
        if (next === CH_EQUALS) {
          pos++;
          push(T.LessOrEquals, begin, pos);
          continue;
        }
        if (next === CH_GREATER) {
          pos++;
          push(T.NotEquals, begin, pos);
          continue;
        }
      }
      push(T.Less, begin, pos);
      continue;
    }

    if (c === CH_GREATER) {
      pos++;
      if (pos < end && sql.charCodeAt(pos) === CH_EQUALS) {
        pos++;
        push(T.GreaterOrEquals, begin, pos);
        continue;
      }
      push(T.Greater, begin, pos);
      continue;
    }

    if (c === CH_COLON) {
      pos++;
      if (pos < end && sql.charCodeAt(pos) === CH_COLON) {
        pos++;
        push(T.DoubleColon, begin, pos);
        continue;
      }
      push(T.Colon, begin, pos);
      continue;
    }

    if (c === CH_PIPE) {
      pos++;
      if (pos < end) {
        const next = sql.charCodeAt(pos);
        if (next === CH_PIPE) {
          pos++;
          push(T.Concatenation, begin, pos);
          continue;
        }
        if (next === CH_GREATER) {
          pos++;
          push(T.PipeOperator, begin, pos);
          continue;
        }
      }
      push(T.PipeMark, begin, pos);
      continue;
    }

    if (c === CH_AT) {
      pos++;
      if (pos < end && sql.charCodeAt(pos) === CH_AT) {
        pos++;
        push(T.DoubleAt, begin, pos);
        continue;
      }
      push(T.At, begin, pos);
      continue;
    }

    if (c === CH_BACKSLASH) {
      pos++;
      if (pos < end && sql.charCodeAt(pos) === CH_LOWERG) {
        pos++;
        push(T.VerticalDelimiter, begin, pos);
        continue;
      }
      push(T.Error, begin, pos);
      continue;
    }

    if (c === 0x2212) {
      // MINUS SIGN
      pos++;
      push(T.Minus, begin, pos);
      continue;
    }
    if (c === 0x2018) {
      quotedStringUnicode(0x2019, T.StringLiteral, T.ErrorSingleQuoteIsNotClosed);
      continue;
    }
    if (c === 0x201c) {
      quotedStringUnicode(0x201d, T.QuotedIdentifier, T.ErrorDoubleQuoteIsNotClosed);
      continue;
    }

    if (c === CH_DOLLAR) {
      // `$tag$ … $tag$`, else a standalone dollar sign, else part of a word.
      const tagEnd = sql.indexOf('$', pos + 1);
      if (tagEnd !== -1) {
        let validName = true;
        for (let i = pos + 1; i < tagEnd; i++) {
          if (!isWordChar(sql.charCodeAt(i))) {
            validName = false;
            break;
          }
        }
        if (validName) {
          const tag = sql.slice(pos, tagEnd + 1);
          const closing = sql.indexOf(tag, tagEnd + 1);
          if (closing !== -1) {
            pos = closing + tag.length;
            push(T.HereDoc, begin, pos);
            continue;
          }
        }
      }
      if (pos + 1 >= end || !isWordChar(sql.charCodeAt(pos + 1))) {
        pos++;
        push(T.DollarSign, begin, pos);
        continue;
      }
    }

    if (
      pos + 2 < end &&
      sql.charCodeAt(pos + 1) === CH_SINGLEQUOTE &&
      (c === CH_LOWERX || c === CH_UPPERX || c === CH_LOWERB || c === CH_UPPERB)
    ) {
      quotedHexOrBinString();
      continue;
    }

    if (isWordChar(c) || c === CH_DOLLAR) {
      pos++;
      while (pos < end) {
        const w = sql.charCodeAt(pos);
        if (!isWordChar(w) && w !== CH_DOLLAR) {
          break;
        }
        pos++;
      }
      push(T.BareWord, begin, pos);
      continue;
    }

    // `skipWhitespacesUTF8` consumes ASCII *and* Unicode whitespace in one run,
    // unlike the ASCII branch above which stops at the first non-ASCII space.
    if (isWhitespaceUnicode2(c) || isWhitespaceUnicode3(c)) {
      while (pos < end) {
        const w = sql.charCodeAt(pos);
        if (isWhitespaceASCII(w) || isWhitespaceUnicode2(w) || isWhitespaceUnicode3(w)) {
          pos++;
        } else {
          break;
        }
      }
      push(T.Whitespace, begin, pos);
      continue;
    }

    // Unrecognized: consume one whole code point.
    pos++;
    if (c >= 0xd800 && c <= 0xdbff && pos < end) {
      const low = sql.charCodeAt(pos);
      if (low >= 0xdc00 && low <= 0xdfff) {
        pos++;
      }
    }
    push(T.Error, begin, pos);
  }

  push(T.EndOfStream, end, end);

  return {
    kinds: kinds.subarray(0, count),
    starts: starts.subarray(0, count),
    ends: ends.subarray(0, count),
    count,
  };
}

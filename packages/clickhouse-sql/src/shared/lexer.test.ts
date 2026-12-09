import { describe, expect, it } from 'vitest';
import { CH_TOKEN_NAMES } from '../../artifacts/tokens.ts';
import { isErrorToken, tokenize } from './lexer.ts';

function names(sql: string): string[] {
  const stream = tokenize(sql);
  const out: string[] = [];
  for (let i = 0; i < stream.count; i++) {
    out.push(`${CH_TOKEN_NAMES[stream.kinds[i]!]}:${sql.slice(stream.starts[i], stream.ends[i])}`);
  }
  return out;
}

describe('tokenize', () => {
  it('reports ClickHouse token kinds with spans', () => {
    expect(names("SELECT a.b, 'x' FROM t WHERE c >= {p:UInt64}")).toEqual([
      'BareWord:SELECT',
      'Whitespace: ',
      'BareWord:a',
      'Dot:.',
      'BareWord:b',
      'Comma:,',
      'Whitespace: ',
      "StringLiteral:'x'",
      'Whitespace: ',
      'BareWord:FROM',
      'Whitespace: ',
      'BareWord:t',
      'Whitespace: ',
      'BareWord:WHERE',
      'Whitespace: ',
      'BareWord:c',
      'Whitespace: ',
      'GreaterOrEquals:>=',
      'Whitespace: ',
      'OpeningCurlyBrace:{',
      'BareWord:p',
      'Colon::',
      'BareWord:UInt64',
      'ClosingCurlyBrace:}',
      'EndOfStream:',
    ]);
  });

  it('reads numbers the way ClickHouse does', () => {
    expect(names('1e3 0x1F 1_000 (.5) 1. x.1')).toEqual([
      'Number:1e3',
      'Whitespace: ',
      'Number:0x1F',
      'Whitespace: ',
      'Number:1_000',
      'Whitespace: ',
      'OpeningRoundBracket:(',
      'Number:.5',
      'ClosingRoundBracket:)',
      'Whitespace: ',
      'Number:1.',
      'Whitespace: ',
      'BareWord:x',
      'Dot:.',
      'Number:1',
      'EndOfStream:',
    ]);
  });

  it('keeps escapes and doubled quotes inside a literal', () => {
    expect(names("'it''s' 'a\\'b' `q``q` \"d\"")).toEqual([
      "StringLiteral:'it''s'",
      'Whitespace: ',
      "StringLiteral:'a\\'b'",
      'Whitespace: ',
      'QuotedIdentifier:`q``q`',
      'Whitespace: ',
      'QuotedIdentifier:"d"',
      'EndOfStream:',
    ]);
  });

  it('reads comments, heredocs and multi-character operators', () => {
    expect(names('a -- c\n/* b */ $t$x$t$ <=> || -> ::')).toEqual([
      'BareWord:a',
      'Whitespace: ',
      'Comment:-- c',
      'Whitespace:\n',
      'Comment:/* b */',
      'Whitespace: ',
      'HereDoc:$t$x$t$',
      'Whitespace: ',
      'Spaceship:<=>',
      'Whitespace: ',
      'Concatenation:||',
      'Whitespace: ',
      'Arrow:->',
      'Whitespace: ',
      'DoubleColon:::',
      'EndOfStream:',
    ]);
  });

  it('produces error tokens instead of throwing', () => {
    const stream = tokenize("SELECT 'open");
    const kinds = [...stream.kinds].map((kind) => CH_TOKEN_NAMES[kind]);
    expect(kinds).toEqual(['BareWord', 'Whitespace', 'ErrorSingleQuoteIsNotClosed', 'EndOfStream']);
    expect(isErrorToken(stream.kinds[2]!)).toBe(true);
  });

  it('counts offsets in UTF-16 code units', () => {
    expect(names("'ü' = 'x'")).toEqual([
      "StringLiteral:'ü'",
      'Whitespace: ',
      'Equals:=',
      'Whitespace: ',
      "StringLiteral:'x'",
      'EndOfStream:',
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import { isWord, tokens } from './tokens.ts';

describe('tokens', () => {
  it('names significant tokens and survives incomplete input', () => {
    expect(tokens('SELECT id F')).toEqual([
      { kind: 'BareWord', text: 'SELECT', start: 0, end: 6 },
      { kind: 'BareWord', text: 'id', start: 7, end: 9 },
      { kind: 'BareWord', text: 'F', start: 10, end: 11 },
    ]);
    expect(tokens("select 'a' /* c */ -- d\n, `b`")?.map((token) => token.kind)).toEqual([
      'BareWord',
      'StringLiteral',
      'Comma',
      'QuotedIdentifier',
    ]);
  });

  it('returns null on a lexer error', () => {
    expect(tokens("SELECT 'open")).toBeNull();
  });

  it('matches keywords case-insensitively, and never a quoted name', () => {
    const [select, from] = tokens('select `from`')!;
    expect(isWord(select!, 'SELECT')).toBe(true);
    expect(isWord(from!, 'FROM')).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import {
  decodeQuotedIdentifier,
  identifierName,
  printIdentifierPart,
  quoteIdentifierIfNeeded,
  quoteString,
  stringValue,
} from './text.ts';

describe('stringValue', () => {
  it.each([
    ["'plain'", 'plain'],
    ["'it''s'", "it's"],
    ["'a\\'b'", "a'b"],
    ["'a\\nb\\t'", 'a\nb\t'],
    ["'a\\Zb'", 'a\\Zb'],
    ["'100\\%'", '100\\%'],
    ["'\\N'", ''],
    ["'\\x41'", 'A'],
    ['$tag$he said "no"$tag$', 'he said "no"'],
    ["x'0A'", '0A'],
    ['‘curly’', 'curly'],
  ])('decodes %s', (text, value) => {
    expect(stringValue({ string: { text } })).toBe(value);
  });
});

describe('identifiers', () => {
  it('decodes quoted names', () => {
    expect(decodeQuotedIdentifier('`a``b`')).toBe('a`b');
    expect(decodeQuotedIdentifier('"a""b"')).toBe('a"b');
    expect(decodeQuotedIdentifier('`a\\\\b`')).toBe('a\\b');
    expect(decodeQuotedIdentifier('“no\\escapes”')).toBe('no\\escapes');
  });

  it('quotes names the parser would read as syntax', () => {
    expect(quoteIdentifierIfNeeded('Level')).toBe('Level');
    expect(quoteIdentifierIfNeeded('from')).toBe('`from`');
    expect(quoteIdentifierIfNeeded('a b')).toBe('`a b`');
    expect(quoteIdentifierIfNeeded('a`b')).toBe('`a\\`b`');
    expect(quoteIdentifierIfNeeded('1x')).toBe('`1x`');
  });

  it('prints parts with their JSON path markers and parameters', () => {
    expect(
      ['json', 'a[]', ':Array(Int64)', '^b', { name: 'c', type: 'Identifier' }].map(
        printIdentifierPart,
      ),
    ).toEqual(['json', 'a[]', ':`Array(Int64)`', '^b', '{c:Identifier}']);
    expect(identifierName({ parts: ['db', 't'] })).toBe('db.t');
    expect(identifierName({ parts: [{ name: 'db', type: 'Identifier' }, 't'] })).toBeUndefined();
  });

  it('encodes a string literal', () => {
    expect(quoteString("it's \\ done")).toBe("'it\\'s \\\\ done'");
  });
});

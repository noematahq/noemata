import { describe, expect, it } from 'vitest';
import { JSONDocument } from './json_document.ts';

class TextDocument extends JSONDocument<unknown> {
  static fromText(text: string): TextDocument {
    return super._fromText<unknown, TextDocument>(text);
  }
}

describe('JSONDocument.syntaxError', () => {
  it('tells JSONC from an incomplete or invalid source', () => {
    const sources = {
      strict: '{ "a": [1, 2] }',
      comment: '{\n  // a comment\n  "a": 1\n}',
      trailingComma: '{ "a": [1, 2,], }',
      truncated: '{ "view": { "tables": \n',
      missingComma: '{ "a": 1 "b": 2 }',
      commentThenTruncated: '{\n  // a comment\n  "a": ',
    };
    expect(
      Object.fromEntries(
        Object.entries(sources).map(([name, text]) => [
          name,
          TextDocument.fromText(text).syntaxError(),
        ]),
      ),
    ).toEqual({
      strict: null,
      comment: { kind: 'jsonc', detail: 'InvalidCommentToken at line 2, column 3' },
      trailingComma: { kind: 'jsonc', detail: 'ValueExpected at line 1, column 14' },
      truncated: { kind: 'incomplete', detail: 'ValueExpected at line 2, column 1' },
      missingComma: { kind: 'invalid', detail: 'CommaExpected at line 1, column 10' },
      commentThenTruncated: { kind: 'incomplete', detail: 'ValueExpected at line 3, column 8' },
    });
  });
});

describe('JSONDocument.getLocation', () => {
  it('locates every value by the pointer that materialization assigns', () => {
    const text = '{\n  "a/b": [\n    { "c": 1 }\n  ],\n  "d": "x"\n}';
    const doc = TextDocument.fromText(text);
    const locate = (pointer: string) => {
      const location = doc.getLocation(pointer);
      return (
        location && {
          line: location.line,
          column: location.column,
          text: text.slice(location.offset, location.offset + location.length),
        }
      );
    };

    expect(
      Object.fromEntries(
        ['', '/a~1b', '/a~1b/0', '/a~1b/0/c', '/d', '/missing'].map((pointer) => [
          pointer,
          locate(pointer),
        ]),
      ),
    ).toEqual({
      '': { line: 1, column: 1, text },
      '/a~1b': { line: 2, column: 10, text: '[\n    { "c": 1 }\n  ]' },
      '/a~1b/0': { line: 3, column: 5, text: '{ "c": 1 }' },
      '/a~1b/0/c': { line: 3, column: 12, text: '1' },
      '/d': { line: 5, column: 8, text: '"x"' },
      '/missing': undefined,
    });
  });

  it('returns no location after the document is disposed', () => {
    const doc = TextDocument.fromText('{ "a": 1 }');
    expect(doc.getLocation('/a')).toBeDefined();

    doc.dispose();

    expect(doc.getLocation('/a')).toBeUndefined();
  });
});

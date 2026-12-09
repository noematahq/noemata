import { describe, expect, it } from 'vitest';
import { BlockSourceDocument } from './block_source_document.ts';

describe('BlockSourceDocument', () => {
  it('parses strict JSON to its value with no syntax errors', () => {
    const doc = BlockSourceDocument.fromText('{ "@block/stat": { "value": 1 } }');
    expect(doc.syntaxError()).toBeNull();
    expect(doc.document).toEqual({ '@block/stat': { value: 1 } });
  });

  it('materializes JSONC but reports it — so enabling JSONC later just stops rejecting', () => {
    const doc = BlockSourceDocument.fromText('{\n  // a comment\n  "@block/md": "hi"\n}');
    expect(doc.document).toEqual({ '@block/md': 'hi' });
    expect(doc.syntaxError()).toEqual({
      kind: 'jsonc',
      detail: 'InvalidCommentToken at line 2, column 3',
    });
  });

  it('throws on empty or unparseable source', () => {
    expect(() => BlockSourceDocument.fromText('')).toThrow();
  });
});

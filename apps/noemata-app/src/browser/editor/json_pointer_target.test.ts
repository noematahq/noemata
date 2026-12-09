import { describe, expect, it } from 'vitest';
import { jsonPointerTarget } from './json_pointer_target.ts';

const TEXT = `{
  "scope": { "params": ["a", "b"] },
  "block": {
    "@block/table": {
      "columns": [
        { "name": "x" },
        { "name": "y" }
      ]
    }
  }
}`;

describe('jsonPointerTarget', () => {
  it.each([
    ['', { line: 1, column: 1 }],
    ['/scope', { line: 2, column: 12 }],
    ['/scope/params', { line: 2, column: 24 }],
    ['/scope/params/1', { line: 2, column: 30 }],
    ['/block/@block/table/columns/1/name', { line: 7, column: 19 }],
  ])('resolves %j', (pointer, target) => {
    expect(jsonPointerTarget(TEXT, pointer)).toEqual(target);
  });

  it.each(['/missing', '/scope/params/2', '/scope/params/x', '/block/@block'])(
    'returns null for %j',
    (pointer) => {
      expect(jsonPointerTarget(TEXT, pointer)).toBeNull();
    },
  );

  it('returns null for text that does not parse', () => {
    expect(jsonPointerTarget('{', '/a')).toBeNull();
  });
});

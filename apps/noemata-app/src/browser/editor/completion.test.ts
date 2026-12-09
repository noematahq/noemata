import { describe, expect, test } from 'vitest';
import { resolveCompletionTarget } from './completion.ts';

/** Resolve the completion target at the single `‸` marker in `marked`. */
const MARKER = '‸';
function at(marked: string) {
  const offset = marked.indexOf(MARKER);
  return resolveCompletionTarget(marked.replace(MARKER, ''), offset);
}

describe('resolveCompletionTarget', () => {
  test('resolves a string value to its path, inner text, and cursor', () => {
    expect(at('{ "x1": "Ser‸" }')).toEqual({
      path: ['x1'],
      value: { x1: 'Ser' },
      text: 'Ser',
      cursor: 3,
      contentStart: 9,
    });
  });

  test('resolves through arrays and nested objects', () => {
    const target = at('{ "select": [ { "a": "co‸" } ] }');
    expect(target?.path).toEqual(['select', 0, 'a']);
    expect(target?.text).toBe('co');
    expect(target?.cursor).toBe(2);
  });

  test('the end-of-content position (before the closing quote) is valid', () => {
    const target = at('{ "x": "abc‸" }');
    expect(target?.text).toBe('abc');
    expect(target?.cursor).toBe(3);
  });

  test('an empty string value resolves with cursor 0', () => {
    const target = at('{ "x": "‸" }');
    expect(target?.text).toBe('');
    expect(target?.cursor).toBe(0);
  });

  test('a property key is not a completion target', () => {
    expect(at('{ "ke‸y": "v" }')).toBeNull();
  });

  test('a non-string value is not a completion target', () => {
    expect(at('{ "n": 1‸2 }')).toBeNull();
  });

  test('whitespace outside any string is not a completion target', () => {
    expect(at('{‸ "x": "y" }')).toBeNull();
  });

  test('returns null for unparseable JSON with no node at the offset', () => {
    expect(at('‸')).toBeNull();
  });
});

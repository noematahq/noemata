import { describe, expect, it } from 'vitest';
import { resolveRevealRange } from './reveal_target.ts';

// A 10-line document where every line is "abcd" (max column 5).
const lineCount = 10;
const maxColumn = () => 5;

describe('resolveRevealRange', () => {
  it('collapses a bare line to a caret at its start', () => {
    expect(resolveRevealRange({ line: 4 }, lineCount, maxColumn)).toEqual({
      startLineNumber: 4,
      startColumn: 1,
      endLineNumber: 4,
      endColumn: 1,
    });
  });

  it('places a caret at a line and column', () => {
    expect(resolveRevealRange({ line: 4, column: 3 }, lineCount, maxColumn)).toEqual({
      startLineNumber: 4,
      startColumn: 3,
      endLineNumber: 4,
      endColumn: 3,
    });
  });

  it('spans a line range to the end of the last line', () => {
    expect(resolveRevealRange({ line: 4, endLine: 7 }, lineCount, maxColumn)).toEqual({
      startLineNumber: 4,
      startColumn: 1,
      endLineNumber: 7,
      endColumn: 5,
    });
  });

  it('honours explicit start and end columns', () => {
    expect(
      resolveRevealRange({ line: 4, column: 2, endLine: 7, endColumn: 3 }, lineCount, maxColumn),
    ).toEqual({ startLineNumber: 4, startColumn: 2, endLineNumber: 7, endColumn: 3 });
  });

  it('clamps a line past the end of the document', () => {
    expect(resolveRevealRange({ line: 99 }, lineCount, maxColumn)).toEqual({
      startLineNumber: 10,
      startColumn: 1,
      endLineNumber: 10,
      endColumn: 1,
    });
  });

  it('clamps a column past the end of the line', () => {
    expect(resolveRevealRange({ line: 2, column: 99 }, lineCount, maxColumn)).toEqual({
      startLineNumber: 2,
      startColumn: 5,
      endLineNumber: 2,
      endColumn: 5,
    });
  });

  it('clamps a line below 1', () => {
    expect(resolveRevealRange({ line: 0 }, lineCount, maxColumn)).toEqual({
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });
});

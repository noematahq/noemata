/**
 * A 1-based position or span to scroll into view (and select) when an editor is
 * focused on demand — e.g. opening a file at `24` (a line) or `24:27` (a line
 * range). `column` defaults to the line start; omitting `endLine` makes it a
 * caret on `line`, while `endLine` makes it a range spanning to `endColumn` (or
 * the end of that line).
 */
export interface EditorRevealTarget {
  line: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
}

/** A concrete 1-based editor range (the shape Monaco's `IRange` expects). */
export interface RevealRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

/**
 * Resolve a {@link EditorRevealTarget} to a concrete range, clamped to the
 * document so an out-of-range target snaps to the nearest valid spot instead of
 * throwing. `lineCount` and `maxColumn(line)` come from the model.
 */
export function resolveRevealRange(
  target: EditorRevealTarget,
  lineCount: number,
  maxColumn: (line: number) => number,
): RevealRange {
  const clampLine = (line: number): number => Math.min(Math.max(Math.trunc(line), 1), lineCount);
  const clampColumn = (line: number, column: number, fallback: number): number =>
    Number.isFinite(column) ? Math.min(Math.max(Math.trunc(column), 1), maxColumn(line)) : fallback;

  const startLineNumber = clampLine(target.line);
  const startColumn =
    target.column === undefined ? 1 : clampColumn(startLineNumber, target.column, 1);

  if (target.endLine === undefined) {
    return { startLineNumber, startColumn, endLineNumber: startLineNumber, endColumn: startColumn };
  }

  const endLineNumber = clampLine(target.endLine);
  const endColumn =
    target.endColumn === undefined
      ? maxColumn(endLineNumber)
      : clampColumn(endLineNumber, target.endColumn, maxColumn(endLineNumber));
  return { startLineNumber, startColumn, endLineNumber, endColumn };
}

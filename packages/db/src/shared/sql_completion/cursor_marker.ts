/** Visible cursor marker used in test SQL strings. */
const CURSOR_MARKER = '‸';

export interface ParsedCursor {
  sql: string;
  position: number;
}

/** Removes the cursor marker and returns its offset. Throws unless the marker appears once. */
export function parseCursorMarker(markedSQL: string): ParsedCursor {
  const first = markedSQL.indexOf(CURSOR_MARKER);
  if (first === -1) {
    throw new Error(`cursor marker ${CURSOR_MARKER} not found in: ${JSON.stringify(markedSQL)}`);
  }
  const second = markedSQL.indexOf(CURSOR_MARKER, first + CURSOR_MARKER.length);
  if (second !== -1) {
    throw new Error(
      `cursor marker ${CURSOR_MARKER} appears more than once in: ${JSON.stringify(markedSQL)}`,
    );
  }
  return {
    sql: markedSQL.slice(0, first) + markedSQL.slice(first + CURSOR_MARKER.length),
    position: first,
  };
}

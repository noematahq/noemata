/** One row or one column: the 4px step of the spacing scale (`spacing.1`). */
const STEP = 'var(--chakra-spacing-1)';

/** A length of `steps` rows or columns. */
export function stepsLength(steps: number | string): string {
  return `calc(${STEP} * ${steps})`;
}

/** Returns a max-height containing the header and as many whole rows as fit. */
export function wholeRowsHeight(space: string, row: string, header = '0px'): string {
  return `calc(${header} + round(down, ${space} - ${header}, ${row}))`;
}

/** Returns the unused height after the header and whole rows in a 100% scrollport. */
export function rowsRemainder(row: string, header: string): string {
  return `calc(100% - ${header} - round(down, 100% - ${header}, ${row}))`;
}

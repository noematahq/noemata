import { CursorRangeError } from './cursor_errors.ts';

/**
 * The address of one record of a statement AST, as a `StatementReader`
 * issues it. A cursor is a number, so a read allocates nothing. It packs
 * three parts into 52 bits, which a JavaScript number holds exactly:
 *
 * - bits 0 to 31: the position of the record in its region, at most
 *   {@link MAX_CURSOR_POSITION};
 * - bits 32 to 41: the index of the region in the statement's region list,
 *   at most {@link MAX_CURSOR_REGION};
 * - bits 42 to 51: the index of the composition environment in which the
 *   holes of the record read their values, at most
 *   {@link MAX_CURSOR_ENVIRONMENT}.
 *
 * Two cursors are equal exactly when they address the same record in the
 * same environment. The planner core never reads the parts.
 */
export type Cursor = number;

/** The cursor of an absent optional part. */
export const NO_CURSOR: Cursor = -1;

/**
 * An operand that reads as the constant `NULL`. A dialect passes it to the
 * operand planner for an operand that the statement leaves out and the
 * operation's layout requires, such as an omitted `ELSE`.
 */
export const NULL_OPERAND: Cursor = -2;

export const MAX_CURSOR_POSITION = 0xffff_ffff;
export const MAX_CURSOR_REGION = 0x3ff;
export const MAX_CURSOR_ENVIRONMENT = 0x3ff;

const POSITIONS = 0x1_0000_0000;
const REGIONS = MAX_CURSOR_REGION + 1;

/** The cursor of the record at `position` of region `region`, read in `environment`. */
export function cursorOf(environment: number, region: number, position: number): Cursor {
  if (environment < 0 || environment > MAX_CURSOR_ENVIRONMENT) {
    throw new CursorRangeError('environment index', environment, MAX_CURSOR_ENVIRONMENT);
  }
  if (region < 0 || region > MAX_CURSOR_REGION) {
    throw new CursorRangeError('region index', region, MAX_CURSOR_REGION);
  }
  if (position < 0 || position > MAX_CURSOR_POSITION) {
    throw new CursorRangeError('record position', position, MAX_CURSOR_POSITION);
  }
  return (environment * REGIONS + region) * POSITIONS + position;
}

/** The position of the record that `cursor` addresses in its region. */
export function cursorPosition(cursor: Cursor): number {
  return cursor >>> 0;
}

/** The index of the region of `cursor` in the statement's region list. */
export function cursorRegion(cursor: Cursor): number {
  return ((cursor - (cursor >>> 0)) / POSITIONS) & MAX_CURSOR_REGION;
}

/** The index of the composition environment of `cursor`. */
export function cursorEnvironment(cursor: Cursor): number {
  return ((cursor - (cursor >>> 0)) / POSITIONS) >>> 10;
}

import type { InternedMark } from '../interned_mark.ts';
import { KeptByOtherDialectError } from '../kept_by_other_dialect_error.ts';
import type { SQLDialect } from '../sql_dialect.ts';
import type { ASTFragment } from './ast_fragment.ts';

/**
 * The AST fragment that a query node, a syntax or a template keeps for one
 * dialect. A holder keeps a fragment for one dialect at a time.
 */
export interface KeptAST {
  readonly dialect: SQLDialect;
  readonly fragment: ASTFragment;
}

/**
 * What a holder keeps after a release of its interning table dropped it:
 * the holder keeps no fragment again, so a later reader composes its AST in
 * the region of the statement that reads it.
 */
export const RELEASED_AST = Symbol('released AST');

/** The field of a holder: a kept fragment, {@link RELEASED_AST}, or `undefined` before the first fragment. */
export type KeptASTField = KeptAST | typeof RELEASED_AST | undefined;

/**
 * The AST fragment that a template keeps of its prepared body for one
 * dialect: the body with a hole for each slot it reads.
 */
export interface KeptBodyAST extends KeptAST {
  /**
   * The index of each slot that the fragment holds a hole for, in ascending
   * order. An invocation composes one argument for each of them, and reads
   * no other slot value.
   */
  readonly holes: readonly number[];
  /**
   * The position of each hole of {@link holes}, as a number that the
   * dialect assigns: what an invocation composes the argument as, such as
   * an expression, a select item or a name.
   */
  readonly kinds: readonly number[];
  /**
   * The values that the prepared body fixes, such as the values of a text
   * leaf, for the holes after the template's slots: the value at index `i`
   * is the argument of hole `slots + i`, which each invocation gives a
   * position of its statement.
   */
  readonly values: readonly KeptBodyValue[];
}

/** A value that a prepared body fixes, with the declared type of the record that reads it, or `null` for none. */
export interface KeptBodyValue {
  readonly value: unknown;
  readonly type: string | null;
}

/**
 * What a template keeps for a dialect that composes its prepared body into
 * each statement that invokes it: the records of the body depend on the
 * values of its slots or on the statement, so the body has no fragment with
 * holes. The state follows from the template and the dialect, so the
 * dialect decides it once, and a release does not clear it.
 */
export interface InlineBodyAST {
  readonly dialect: SQLDialect;
  readonly inline: true;
}

/** The field of a template: a kept body fragment, {@link InlineBodyAST}, or `undefined` while it keeps neither. */
export type KeptBodyField = KeptBodyAST | InlineBodyAST | undefined;

/**
 * What an interning table reads of a `QueryTemplate` whose prepared body
 * keeps a fragment in the table's region. A template is no entry of a table,
 * so the table lists it (`QueryInterningTable.keepTemplateAST`).
 */
export interface KeptASTTemplate {
  /** Whether `mark` visited the template. */
  markedIn(mark: InternedMark): boolean;
  keptAST(dialect: SQLDialect): ASTFragment | undefined;
  keepAST(
    dialect: SQLDialect,
    fragment: ASTFragment,
    holes: readonly number[],
    kinds: readonly number[],
    values: readonly KeptBodyValue[],
  ): void;
  dropAST(): ASTFragment | undefined;
}

/**
 * What an interning table reads of a statement whose fragments its owner
 * composed into the table's kept region, such as the prepared form of an
 * instance statement. The statement is no entry of a table, so the table
 * lists it (`QueryInterningTable.keepStatementAST`).
 */
export interface KeptASTStatement {
  /**
   * The statement's index in its table's list, set by the table; `-1` when
   * no table lists the statement.
   */
  keptIndex: number;
  /** Whether `mark` visited the statement. */
  markedIn(mark: InternedMark): boolean;
  /**
   * Marks the statement as released and returns its fragments in the table's
   * kept region, which the release drops. A released statement is read no
   * more.
   */
  dropAST(): readonly ASTFragment[];
}

/**
 * The fragment in `kept` for `dialect`, or `undefined` when the holder
 * keeps none.
 * @throws KeptByOtherDialectError when the holder keeps a fragment of another dialect.
 */
export function keptFragment(kept: KeptASTField, dialect: SQLDialect): ASTFragment | undefined {
  if (kept === undefined || kept === RELEASED_AST) {
    return undefined;
  }
  if (kept.dialect !== dialect) {
    throw new KeptByOtherDialectError(kept.dialect, dialect);
  }
  return kept.fragment;
}

/** The fragment in `kept`, of whatever dialect, or `undefined` when the holder keeps none. */
export function droppedFragment(kept: KeptASTField): ASTFragment | undefined {
  return kept === undefined || kept === RELEASED_AST ? undefined : kept.fragment;
}

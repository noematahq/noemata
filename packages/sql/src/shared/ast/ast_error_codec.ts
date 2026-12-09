import {
  ASTFormatMismatchError,
  ASTRegionDisposedError,
  ASTStaleFragmentError,
  ASTSyncError,
  DuplicateASTRegionError,
  UnknownASTChunkError,
  UnknownASTRegionError,
} from './ast_errors.ts';

/** One kind of AST error: its class, and the arguments of its constructor as values of a flat array. */
interface ASTErrorKind {
  is(error: unknown): boolean;
  /** Appends the constructor arguments of `error`, which `is` holds for. */
  append(out: unknown[], error: unknown): void;
  /** The error whose constructor arguments start at `at` of `values`. */
  read(values: readonly unknown[], at: number): Error;
}

/** Declares a kind whose `append` reads the error as the class that `is` tests for. */
function kind<E extends Error>(
  is: (error: unknown) => error is E,
  append: (out: unknown[], error: E) => void,
  read: (values: readonly unknown[], at: number) => E,
): ASTErrorKind {
  return { is, append: (out, error) => append(out, error as E), read };
}

/**
 * The errors that a holder of regions and a reader of fragments raise for a
 * statement they cannot read. An error crosses to another thread as its
 * index here and the arguments of its constructor, and the thread that sent
 * the task builds the same error from the values. The index is part of the
 * task protocol, so the order is fixed.
 */
const KINDS: readonly ASTErrorKind[] = [
  kind(
    ASTStaleFragmentError.is,
    (out, error) => out.push(error.region),
    (values, at) => new ASTStaleFragmentError(values[at] as number),
  ),
  kind(
    ASTRegionDisposedError.is,
    (out, error) => out.push(error.region),
    (values, at) => new ASTRegionDisposedError(values[at] as number),
  ),
  kind(
    DuplicateASTRegionError.is,
    (out, error) => out.push(error.region),
    (values, at) => new DuplicateASTRegionError(values[at] as number),
  ),
  kind(
    UnknownASTRegionError.is,
    (out, error) => out.push(error.region),
    (values, at) => new UnknownASTRegionError(values[at] as number),
  ),
  kind(
    UnknownASTChunkError.is,
    (out, error) => out.push(error.region, error.chunk),
    (values, at) => new UnknownASTChunkError(values[at] as number, values[at + 1] as number),
  ),
  kind(
    ASTSyncError.is,
    (out, error) => out.push(error.detail),
    (values, at) => new ASTSyncError(values[at] as string),
  ),
  kind(
    ASTFormatMismatchError.is,
    (out, error) => out.push(error.dialect),
    (values, at) => new ASTFormatMismatchError(values[at] as string | null),
  ),
];

/** The index in {@link KINDS} of the kind of `error`, or -1 when it is none of them. */
function kindOf(error: unknown): number {
  for (let index = 0; index < KINDS.length; index++) {
    if (KINDS[index]!.is(error)) {
      return index;
    }
  }
  return -1;
}

/**
 * Whether `error` is one of the errors above: the reader could not read the
 * statement, so the statement was neither planned nor run. A reader on the
 * calling thread throws these errors, and a worker answers its task with
 * them ({@link appendASTError}).
 */
export function isASTError(error: unknown): boolean {
  return kindOf(error) !== -1;
}

/**
 * Appends `error` to `out` when it is one of the errors above, and returns
 * whether it is.
 */
export function appendASTError(out: unknown[], error: unknown): boolean {
  const index = kindOf(error);
  if (index === -1) {
    return false;
  }
  out.push(index);
  KINDS[index]!.append(out, error);
  return true;
}

/** The error that {@link appendASTError} appended at `at` of `values`. */
export function readASTError(values: readonly unknown[], at: number): Error {
  const index = values[at];
  const known = typeof index === 'number' ? KINDS[index] : undefined;
  return known === undefined
    ? new ASTSyncError(`an answer carries an error of the unknown kind ${String(index)}`)
    : known.read(values, at + 1);
}

/** A write to an atomic area with the `always` condition, which cannot be compare-and-swap. */
export class UnconditionalAtomicWriteError extends Error {
  constructor(path: string) {
    super(`Write to "${path}" in an atomic area needs ifMatch or ifAbsent`);
    this.name = 'UnconditionalAtomicWriteError';
  }

  static is(error: unknown): error is UnconditionalAtomicWriteError {
    return error instanceof UnconditionalAtomicWriteError;
  }
}

/** Contents above `ATOMIC_AREA_MAX_BYTES` written to an atomic area. */
export class AtomicAreaFileTooLargeError extends Error {
  constructor(path: string, bytes: number, limit: number) {
    super(`"${path}" is ${bytes} bytes; an atomic area file holds at most ${limit}`);
    this.name = 'AtomicAreaFileTooLargeError';
  }

  static is(error: unknown): error is AtomicAreaFileTooLargeError {
    return error instanceof AtomicAreaFileTooLargeError;
  }
}

/** A delete of a coordinator value, which the coordinator does not support. */
export class AtomicAreaDeleteError extends Error {
  constructor(path: string) {
    super(`"${path}" is a coordinator value and cannot be deleted`);
    this.name = 'AtomicAreaDeleteError';
  }

  static is(error: unknown): error is AtomicAreaDeleteError {
    return error instanceof AtomicAreaDeleteError;
  }
}

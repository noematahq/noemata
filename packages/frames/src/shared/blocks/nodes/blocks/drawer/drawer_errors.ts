/**
 * Thrown when the Expression supplied to `@block/drawer`'s subject
 * slot does not compile to a `BehaviorSubject<boolean>`. The drawer
 * both reads (open state) and writes (close) through this subject,
 * so the source must be writable and carry a current value.
 */
export class BlockDrawerSubjectError extends Error {
  constructor(message?: string) {
    super(
      message ?? '@block/drawer requires an Expression that resolves to a BehaviorSubject<boolean>',
    );
    this.name = 'BlockDrawerSubjectError';
  }

  static is(value: unknown): value is BlockDrawerSubjectError {
    return value instanceof BlockDrawerSubjectError;
  }
}

import type { ValidationDiagnostic } from '@noemata/frames/shared/store/validation_diagnostics.ts';

/** Diagnostics from validating or testing a file selection. */
export interface CheckDiagnostics {
  /** Static validation findings of the selected files. */
  validation: { errors: ValidationDiagnostic[]; warnings: ValidationDiagnostic[] };
  /**
   * Printable live-test failures and warnings for notices and pending tables
   * from comparing the checkout's `table` entries with the database. Both
   * arrays are empty when live tests do not run.
   */
  tests: { errors: string[]; warnings: string[] };
}

/** A selection can match no paths, affect no frames, fail to start, or complete with diagnostics. */
export type AffectedCheckOutcome =
  | { noMatch: {} }
  | { noFrames: {} }
  | { aborted: { reason: string } }
  | { completed: CheckDiagnostics };

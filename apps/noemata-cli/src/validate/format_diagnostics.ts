import path from 'node:path';
import type { ValidationDiagnostic } from '@noemata/frames/shared/store/validation_diagnostics.ts';
import type { CheckDiagnostics } from '../checks/outcome.ts';

/** The directories that a printed workspace path resolves against. */
export interface DiagnosticPaths {
  /** The project directory, which workspace paths are relative to. */
  projectDir: string;
  /** The current directory, which printed paths are relative to. */
  cwd: string;
}

/**
 * Renders `diagnostics` as one block per file, ordered by each file's first
 * diagnostic. Each diagnostic starts with a path relative to `paths.cwd`,
 * followed by its line, column, message, and any source excerpt indented by
 * two spaces.
 */
export function formatDiagnosticsByFile(
  diagnostics: readonly ValidationDiagnostic[],
  paths: DiagnosticPaths,
): string[] {
  return formatDiagnostics(
    diagnostics,
    ({ path: file, line, column }) =>
      `${path.relative(paths.cwd, path.resolve(paths.projectDir, file))}:${line}:${column}`,
  );
}

/**
 * Renders `diagnostics` as one block per file, ordered by each file's first
 * diagnostic. Each diagnostic starts with the location that `locate` returns,
 * followed by its message and any source excerpt indented by two spaces.
 */
export function formatDiagnostics(
  diagnostics: readonly ValidationDiagnostic[],
  locate: (diagnostic: ValidationDiagnostic) => string,
): string[] {
  return [...Map.groupBy(diagnostics, (diagnostic) => diagnostic.path)].map(([, group]) =>
    group
      .flatMap((diagnostic) => [
        `${locate(diagnostic)} ${diagnostic.message}`,
        ...(diagnostic.snippet === null ? [] : [diagnostic.snippet.replace(/^/gm, '  ')]),
      ])
      .join('\n'),
  );
}

/**
 * Returns validation findings grouped by file, followed by test output at
 * the matching severity, and counts the validation issues and test failures.
 */
export function renderCheckDiagnostics(
  diagnostics: CheckDiagnostics,
  paths: DiagnosticPaths,
): { errors: string[]; warnings: string[]; errorCount: number } {
  const { validation, tests } = diagnostics;
  return {
    errors: [...formatDiagnosticsByFile(validation.errors, paths), ...tests.errors],
    warnings: [...formatDiagnosticsByFile(validation.warnings, paths), ...tests.warnings],
    errorCount: validation.errors.length + tests.errors.length,
  };
}

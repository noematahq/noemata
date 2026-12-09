import type { ValidationDiagnostic } from '../store/validation_diagnostics.ts';

/** Renders `validateAll` diagnostics as one `path:line:column pointer message` line each. */
export function serializeDiagnostics(diagnostics: readonly ValidationDiagnostic[]): string[] {
  return diagnostics.map(
    ({ path, line, column, pointer, message }) =>
      `${path}:${line}:${column} ${formatPointer(pointer)} ${message}`,
  );
}

/**
 * Groups diagnostics by reporting id, sorts the ids, and renders each diagnostic
 * as one `pointer message` line.
 */
export function serializeDiagnosticsById(
  diagnostics: readonly ValidationDiagnostic[],
): Record<string, string[]> {
  const byId: Record<string, string[]> = {};
  for (const { id, pointer, message } of [...diagnostics].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )) {
    (byId[id] ??= []).push(`${formatPointer(pointer)} ${message}`);
  }
  return byId;
}

/** Returns the sorted, distinct reporting ids in `diagnostics`. */
export function diagnosticIds(diagnostics: readonly ValidationDiagnostic[]): string[] {
  return [...new Set(diagnostics.map((diagnostic) => diagnostic.id))].sort();
}

/** Returns the messages of diagnostics reported under `id`. */
export function diagnosticMessagesOf(
  diagnostics: readonly ValidationDiagnostic[],
  id: string,
): string[] {
  return diagnostics.filter((diagnostic) => diagnostic.id === id).map(({ message }) => message);
}

function formatPointer(pointer: string | null): string {
  return pointer === null ? '-' : pointer || '/';
}

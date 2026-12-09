import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { resolveAuthoredPath } from '@noemata/frames-store/resolve_workspace_path.ts';

/** The catalog expressions, whose `filter.paths` name workspace files. */
export const CATALOG_EXPRESSIONS = [
  '@expr/from_workflows',
  '@expr/from_resources',
  '@expr/from_connectors',
  '@expr/from_secrets',
  '@expr/from_templates',
] as const;

/**
 * Resolves each `filter.paths` pattern of a catalog expression input against
 * the document at `documentPath`, keeping a leading `!`. Patterns that leave
 * the workspace stay unchanged.
 */
export function resolveCatalogPaths(input: unknown, documentPath: string): void {
  if (!isPlainObject(input) || !isPlainObject(input.filter) || !Array.isArray(input.filter.paths)) {
    return;
  }
  input.filter.paths = input.filter.paths.map((pattern: unknown) =>
    typeof pattern === 'string' ? resolvePattern(pattern, documentPath) : pattern,
  );
}

function resolvePattern(pattern: string, documentPath: string): string {
  const negated = pattern.startsWith('!');
  const path = negated ? pattern.slice(1) : pattern;
  try {
    return `${negated ? '!' : ''}${resolveAuthoredPath(path, documentPath)}`;
  } catch {
    return pattern;
  }
}

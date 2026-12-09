import type { CompiledPathPattern } from '@noemata/cwd/file_system';
import { compilePathPattern, splitPatternList } from '@noemata/cwd/file_system';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import { InvalidPathFilterParameterPrefixError } from './path_filter_errors.ts';

/**
 * Compile a find's path patterns into an exact ClickHouse predicate over the
 * `path` column, or `null` when they impose no constraint (so the caller omits
 * the clause). Because the translation is exact for the supported pattern
 * subset, `find` needs no in-memory post-filter — the database returns exactly
 * the matching rows.
 *
 * Positive patterns are OR-ed; `!`-negations and `exclude` entries are
 * AND-NOT-ed. A literal pattern compiles to a primary-key point lookup
 * (`path = …`); a wildcard pattern to an anchored RE2 `match(…)` paired with
 * cheap, redundant `startsWith`/`endsWith` hints built from the pattern's
 * literal prefix/suffix. `match` stays authoritative (the hints are sound
 * supersets, so they can never drop a real match), but they let ClickHouse
 * avoid the regex on most rows:
 *  - `startsWith(path, prefix)` prunes primary-key granules (the versions table
 *    is `ORDER BY (path, …)`) — though an OR of positives where any branch lacks
 *    a prefix cannot be pruned, and a prefix shared by most rows prunes little.
 *  - `endsWith(path, suffix)` is a vectorized row filter; under ClickHouse's
 *    lazy AND evaluation the expensive `match` only runs where it holds. This is
 *    the win for suffix globs (a trailing `*.ext`, with or without a prefix) —
 *    especially when the prefix is shared by most rows and so prunes nothing.
 *
 * Patterns are validated against the supported subset (throwing
 * `PathPatternError` for unsupported syntax) by `compilePathPattern`.
 */
export function compilePathFilterSql(options: {
  patterns?: string[];
  exclude?: string[];
  /** Namespace for bindings when composing independently compiled predicates. */
  parameterPrefix?: string;
}): QueryObject | null {
  const prefix = options.parameterPrefix ?? '';
  if (prefix !== '' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(prefix)) {
    throw new InvalidPathFilterParameterPrefixError(prefix);
  }
  const { positive, negated } = splitPatternList(options);

  const parameters: Record<string, string> = {};
  let counter = 0;

  const bind = (value: string): string => {
    const key = `${prefix}pf${counter++}`;
    parameters[key] = value;
    return key;
  };

  const term = (compiled: CompiledPathPattern): string => {
    if (compiled.isLiteral) {
      return `path = {${bind(compiled.literal)}:String}`;
    }
    const conjuncts: string[] = [];
    if (compiled.literalPrefix !== '') {
      conjuncts.push(`startsWith(path, {${bind(compiled.literalPrefix)}:String})`);
    }
    if (compiled.literalSuffix !== '') {
      conjuncts.push(`endsWith(path, {${bind(compiled.literalSuffix)}:String})`);
    }
    conjuncts.push(`match(path, {${bind(`^(?:${compiled.source})$`)}:String})`);
    return conjuncts.length === 1 ? conjuncts[0] : `(${conjuncts.join(' AND ')})`;
  };

  // A positive that matches everything (e.g. `**`, `**/*`) adds no constraint.
  const positiveTerms = positive
    .map(compilePathPattern)
    .filter((compiled) => !compiled.matchesEverything)
    .map(term);
  const negativeTerms = negated.map(compilePathPattern).map(term);

  const clauses: string[] = [];
  if (positiveTerms.length > 0) {
    clauses.push(`(${positiveTerms.join(' OR ')})`);
  }
  if (negativeTerms.length > 0) {
    clauses.push(`NOT (${negativeTerms.join(' OR ')})`);
  }

  if (clauses.length === 0) {
    return null;
  }
  return { sql: clauses.join(' AND '), parameters };
}

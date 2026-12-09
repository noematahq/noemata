/**
 * Simple fuzzy-match scorer for the command palette.
 *
 * Matches characters from `query` against `target` in order, allowing
 * gaps. Consecutive matches and word-boundary matches score higher.
 *
 * Returns `null` if the query does not match. Otherwise returns a score
 * (higher is better). Case-insensitive.
 *
 * @example
 * ```ts
 * fuzzyMatch('svc', 'apm/service.json')    // → { score: … }
 * fuzzyMatch('xyz', 'apm/service.json')    // → null
 * fuzzyMatch('', 'anything')               // → { score: 0 }
 * ```
 */
export function fuzzyMatch(query: string, target: string): { score: number } | null {
  if (query.length === 0) {
    return { score: 0 };
  }

  const lowerQuery = query.toLowerCase();
  const lowerTarget = target.toLowerCase();

  if (lowerQuery.length > lowerTarget.length) {
    return null;
  }

  let score = 0;
  let queryIndex = 0;
  let lastMatchIndex = -2;

  for (let targetIndex = 0; targetIndex < lowerTarget.length; targetIndex++) {
    if (queryIndex >= lowerQuery.length) {
      break;
    }

    if (lowerTarget[targetIndex] === lowerQuery[queryIndex]) {
      // Base score for a match.
      score += 1;

      // Bonus for consecutive matches.
      if (targetIndex === lastMatchIndex + 1) {
        score += 3;
      }

      // Bonus for matching at a word boundary (start, after `/`, after `-`, after `_`).
      if (
        targetIndex === 0 ||
        lowerTarget[targetIndex - 1] === '/' ||
        lowerTarget[targetIndex - 1] === '-' ||
        lowerTarget[targetIndex - 1] === '_' ||
        lowerTarget[targetIndex - 1] === '.'
      ) {
        score += 5;
      }

      // Bonus for matching at a case boundary (camelCase).
      if (
        targetIndex > 0 &&
        target[targetIndex - 1] === target[targetIndex - 1]!.toLowerCase() &&
        target[targetIndex] === target[targetIndex]!.toUpperCase()
      ) {
        score += 3;
      }

      lastMatchIndex = targetIndex;
      queryIndex++;
    }
  }

  // All query characters must be consumed for a match.
  if (queryIndex < lowerQuery.length) {
    return null;
  }

  // Penalise long targets slightly so shorter, more specific matches rank higher.
  score -= lowerTarget.length * 0.1;

  return { score };
}

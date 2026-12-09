/**
 * Compare two ClickHouse-style dotted version strings (e.g. `26.4`,
 * `26.4.3.29`). Returns a negative number when `a < b`, zero when
 * equal, positive when `a > b`. Missing segments count as zero, so
 * `26.4` < `26.4.0.1` and `26` < `26.0.0.1`.
 *
 * Non-numeric segments cause a NaN comparison which lands at `0` for
 * that segment — good enough for our purposes since ClickHouse
 * versions are strict integers per segment.
 */
export function compareVersions(a: string, b: string): number {
  const aParts = a.split('.').map((s) => Number.parseInt(s, 10));
  const bParts = b.split('.').map((s) => Number.parseInt(s, 10));
  const length = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < length; i += 1) {
    const ai = aParts[i] ?? 0;
    const bi = bParts[i] ?? 0;
    if (Number.isNaN(ai) || Number.isNaN(bi)) {
      continue;
    }
    if (ai > bi) {
      return 1;
    }
    if (ai < bi) {
      return -1;
    }
  }
  return 0;
}

/**
 * True when {@link requested} would be a downgrade relative to
 * {@link locked}, ignoring `latest` (which we treat as "whatever the
 * installer picks" — no warning). When the locked version is a
 * prefix-extension of the request (e.g. requested `26.4`, locked
 * `26.4.3.29`) we treat it as staying on the same minor, not a
 * downgrade, matching `satisfies()` semantics.
 */
export function isDowngrade(requested: string, locked: string | undefined): boolean {
  if (!locked || requested === 'latest') {
    return false;
  }
  if (locked === requested || locked.startsWith(`${requested}.`)) {
    return false;
  }
  return compareVersions(requested, locked) < 0;
}

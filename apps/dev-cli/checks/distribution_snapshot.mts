/** Path of the distributable's size snapshot, relative to the repository root. */
export const DISTRIBUTION_SNAPSHOT = 'apps/noemata-cli/distribution_snapshot.json';

/**
 * A recorded size changes only when the measured build size differs from it by
 * more than this percentage.
 */
export const SIZE_TOLERANCE_PERCENT = 2;

/**
 * Formats sizes to 0.1 MB or, below 1 MB, to whole kB. Whole-kB rounding is
 * coarser than {@link SIZE_TOLERANCE_PERCENT} for sizes of a few kB.
 */
export function formatSize(bytes: number): string {
  return bytes < 1e6 ? `${Math.round(bytes / 1e3)} kB` : `${(bytes / 1e6).toFixed(1)} MB`;
}

/** Parse a formatted size into bytes, or return `undefined` for other strings. */
export function parseSize(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?) (kB|MB)$/.exec(text);
  return match === null ? undefined : Number(match[1]) * (match[2] === 'MB' ? 1e6 : 1e3);
}

/**
 * Returns the sizes to record. A size keeps its recorded value while the
 * measured size is within {@link SIZE_TOLERANCE_PERCENT} of it, and takes the
 * measured value otherwise.
 */
export function recordedSizes(
  measured: Readonly<Record<string, number>>,
  recorded: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(measured).map(([name, bytes]) => {
      const previous = recorded[name];
      const previousBytes = previous === undefined ? undefined : parseSize(previous);
      if (
        previous !== undefined &&
        previousBytes !== undefined &&
        Math.abs(bytes - previousBytes) * 100 <= previousBytes * SIZE_TOLERANCE_PERCENT
      ) {
        return [name, previous];
      }
      return [name, formatSize(bytes)];
    }),
  );
}

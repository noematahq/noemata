import type { ExtractionOptions } from '@uwdata/flechette';

/** Keeps 64-bit Arrow integers as `bigint` across reads, files, and worker transfers. */
export const ARROW_READ_OPTIONS: ExtractionOptions = { useBigInt: true };

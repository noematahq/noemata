import path from 'node:path';

/** Directory where Node stores the V8 code cache between test runs. */
const COMPILE_CACHE_DIR = path.join(
  import.meta.dirname,
  'node_modules',
  '.cache',
  'node-compile-cache',
);

/**
 * Sets `NODE_COMPILE_CACHE` for test workers and child Node processes when
 * neither `NODE_COMPILE_CACHE` nor `NODE_DISABLE_COMPILE_CACHE` is set.
 *
 * Node reads compiled modules from {@link COMPILE_CACHE_DIR}. Vitest removes
 * `NODE_COMPILE_CACHE` from workers when V8 coverage is enabled.
 */
export default function setup(): void {
  if (
    process.env.NODE_COMPILE_CACHE === undefined &&
    process.env.NODE_DISABLE_COMPILE_CACHE === undefined
  ) {
    process.env.NODE_COMPILE_CACHE = COMPILE_CACHE_DIR;
  }
}

import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

/** With NOEMATA_COMPILE_LEDGER set, every compile appends a line to that file (see `compile_ledger.ts`). */
const COMPILE_LEDGER_SETUP =
  process.env.NOEMATA_COMPILE_LEDGER === undefined || process.env.NOEMATA_COMPILE_LEDGER === ''
    ? []
    : [join(import.meta.dirname, '../../../sql/src/shared/testing/compile_ledger.setup.ts')];

export default defineConfig({
  test: {
    pool: 'forks',
    // Files in a worker share a module registry. Suites that mutate module
    // state or mock an already-imported module need `isolate: true`.
    isolate: false,
    // Keeps transformed modules in `node_modules/.vitest-cache` between runs.
    fsModuleCache: true,
    testTimeout: 10000,
    setupFiles: COMPILE_LEDGER_SETUP,
    include: ['**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules'],
  },
});

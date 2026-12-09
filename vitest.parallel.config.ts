import { defineConfig } from 'vitest/config';
import {
  EXPERIMENTAL_OPTIONS,
  FORCE_RERUN_TRIGGERS,
  GLOBAL_SETUP,
  REPORTERS,
  SEQUENCE,
  PARALLEL_PROJECT_GLOBS,
} from './vitest.projects.ts';

/**
 * Pass 1 of the two-pass `pnpm test:run`: the full unit suite minus the
 * isolated projects (see vitest.projects.ts). Those run in a serial pass 2 so
 * they never compete for CPU/FSEvents with the parallel bulk.
 */
export default defineConfig({
  test: {
    forceRerunTriggers: FORCE_RERUN_TRIGGERS,
    globalSetup: GLOBAL_SETUP,
    projects: PARALLEL_PROJECT_GLOBS,
    experimental: EXPERIMENTAL_OPTIONS,
    reporters: REPORTERS,
    sequence: SEQUENCE,
  },
});

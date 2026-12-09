import { defineConfig } from 'vitest/config';
import {
  EXPERIMENTAL_OPTIONS,
  FORCE_RERUN_TRIGGERS,
  GLOBAL_SETUP,
  REPORTERS,
  SEQUENCE,
  ISOLATED_PROJECT_GLOBS,
} from './vitest.projects.ts';

/**
 * Pass 2 of the two-pass `pnpm test:run`: only the isolated projects (see
 * vitest.projects.ts), run with file parallelism off so their real-fs / timing
 * tests execute serially on an otherwise-idle machine.
 */
export default defineConfig({
  test: {
    forceRerunTriggers: FORCE_RERUN_TRIGGERS,
    globalSetup: GLOBAL_SETUP,
    projects: ISOLATED_PROJECT_GLOBS,
    experimental: EXPERIMENTAL_OPTIONS,
    reporters: REPORTERS,
    sequence: SEQUENCE,
  },
});

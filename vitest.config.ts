import { defineConfig } from 'vitest/config';
import {
  EXPERIMENTAL_OPTIONS,
  BASE_PROJECT_GLOBS,
  FORCE_RERUN_TRIGGERS,
  GLOBAL_SETUP,
  REPORTERS,
  SEQUENCE,
} from './vitest.projects.ts';

export default defineConfig({
  test: {
    forceRerunTriggers: FORCE_RERUN_TRIGGERS,
    globalSetup: GLOBAL_SETUP,
    projects: BASE_PROJECT_GLOBS,
    experimental: EXPERIMENTAL_OPTIONS,
    reporters: REPORTERS,
    sequence: SEQUENCE,
  },
});

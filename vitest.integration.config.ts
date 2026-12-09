import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { GLOBAL_SETUP, REPORTERS } from './vitest.projects.ts';

export default defineConfig({
  root: import.meta.dirname,
  test: {
    globalSetup: [
      ...GLOBAL_SETUP,
      path.join(import.meta.dirname, 'vitest.integration_parallelism.ts'),
    ],
    maxWorkers: '75%',
    reporters: REPORTERS,
    projects: ['packages/**/vitest.integration.config.ts', 'apps/**/vitest.integration.config.ts'],
  },
});

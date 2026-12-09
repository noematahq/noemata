import path from 'node:path';
import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/integration';

const next = mergeConfig(config, {
  root: import.meta.dirname,
  test: {
    name: '@noemata/clickhouse/server',
    globalSetup: path.join(import.meta.dirname, 'setup_ch.ts'),
    // Absolute, because knip resolves a relative `setupFiles` entry against the package directory.
    setupFiles: [path.join(import.meta.dirname, 'workflows/planner_coverage_setup.ts')],
  },
});

export default next;

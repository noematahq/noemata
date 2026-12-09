import path from 'node:path';
import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/integration';

export default mergeConfig(config, {
  root: import.meta.dirname,
  test: {
    name: '@noemata/clickhouse/shared',
    globalSetup: path.join(import.meta.dirname, '../server/setup_ch.ts'),
  },
});

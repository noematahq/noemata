import { join } from 'node:path';
import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/browser';

export default mergeConfig(config, {
  test: {
    name: '@noemata/noemata-app/browser',
    setupFiles: [join(import.meta.dirname, 'test_setup.ts')],
  },
});

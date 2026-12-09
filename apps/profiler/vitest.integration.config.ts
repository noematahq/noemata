import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/integration';

export default mergeConfig(config, {
  root: import.meta.dirname,
  test: {
    name: '@noemata/profiler/integration',
    testTimeout: 15_000,
  },
});

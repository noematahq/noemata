import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/integration';

export default mergeConfig(config, {
  root: import.meta.dirname,
  test: {
    name: '@noemata/gantry/integration',
    // Spawns the Noemata CLI to install integrations into a throwaway project.
    testTimeout: 120_000,
  },
});

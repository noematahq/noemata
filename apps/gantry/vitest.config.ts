import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/node';

export default mergeConfig(config, {
  test: {
    name: '@noemata/gantry',
    exclude: ['**/node_modules', '**/*.integration.test.*'],
  },
});

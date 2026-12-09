import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/browser';

export default mergeConfig(config, {
  test: {
    name: '@noemata/specs/browser',
  },
});

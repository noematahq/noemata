import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/shared';

export default mergeConfig(config, {
  test: {
    name: '@noemata/telemetry/browser',
  },
});

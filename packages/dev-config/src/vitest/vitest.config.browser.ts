import { mergeConfig } from 'vitest/config';
import config from './vitest.config.base.ts';

export default mergeConfig(config, {
  test: {
    environment: 'happy-dom',
  },
});

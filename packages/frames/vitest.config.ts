import { join } from 'node:path';
import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/shared';

export default mergeConfig(config, {
  test: {
    name: '@noemata/frames',
    setupFiles: [
      join(import.meta.dirname, 'src/vitest.zone.setup.ts'),
      join(import.meta.dirname, 'src/vitest.setup.ts'),
    ],
  },
});

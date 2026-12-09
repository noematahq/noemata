import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/integration';

export default mergeConfig(config, {
  test: {
    name: 'noemata/integration',
    // Mute the CLI's clack `log.*` chrome so it does not pollute test output.
    setupFiles: ['./src/testing/silence_clack.ts'],
  },
});

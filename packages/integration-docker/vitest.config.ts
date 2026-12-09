import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/node';

export default mergeConfig(config, {
  test: {
    name: '@noemata/integration-docker',
    exclude: ['**/node_modules', '**/*.integration.test.*'],
    // Detection suites `vi.mock` the SDK's probe helpers; per-file isolation keeps
    // the mock from leaking across files in one worker.
    isolate: true,
  },
});

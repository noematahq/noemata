import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/node';
import { moduleMockProjects } from '@noemata/dev-config/vitest/module_mocks';

const projects = moduleMockProjects(
  mergeConfig(config, {
    test: {
      exclude: ['**/node_modules', '**/*.integration.test.*'],
      // Mute the CLI's clack `log.*` chrome so it does not pollute test output.
      setupFiles: ['./src/testing/silence_clack.ts'],
    },
  }),
  { name: 'noemata', dir: import.meta.dirname },
);

/** The unit test files that mock modules; `vitest.mocks.config.ts` runs them. */
export const MODULE_MOCK_PROJECT = projects.mocks;

export default projects.shared;

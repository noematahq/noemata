import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/node';
import { moduleMockProjects } from '@noemata/dev-config/vitest/module_mocks';

// The detection suites mock the SDK's probe helpers, so they run in project
// `@noemata/integrations/mocks`.
const projects = moduleMockProjects(
  mergeConfig(config, { test: { exclude: ['**/node_modules', '**/*.integration.test.*'] } }),
  { name: '@noemata/integrations', dir: import.meta.dirname },
);

/** The unit test files that mock modules; `vitest.mocks.config.ts` runs them. */
export const MODULE_MOCK_PROJECT = projects.mocks;

export default projects.shared;

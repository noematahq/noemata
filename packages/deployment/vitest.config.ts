import config from '@noemata/dev-config/vitest/node';
import { moduleMockProjects } from '@noemata/dev-config/vitest/module_mocks';

// The HTTP transport suites mock `node:dns`, so they run in project
// `@noemata/deployment/mocks`, apart from the loopback suite, which uses the
// real module.
const projects = moduleMockProjects(config, {
  name: '@noemata/deployment',
  dir: import.meta.dirname,
});

/** The unit test files that mock modules; `vitest.mocks.config.ts` runs them. */
export const MODULE_MOCK_PROJECT = projects.mocks;

export default projects.shared;

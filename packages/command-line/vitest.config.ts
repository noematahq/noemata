import config from '@noemata/dev-config/vitest/node';
import { moduleMockProjects } from '@noemata/dev-config/vitest/module_mocks';

// The terminal IO suite mocks `@clack/prompts`; the command-line suite spies
// on the stream IO module. Both run in `@noemata/command-line/mocks`.
const projects = moduleMockProjects(config, {
  name: '@noemata/command-line',
  dir: import.meta.dirname,
});

/** The unit test files that mock modules; `vitest.mocks.config.ts` runs them. */
export const MODULE_MOCK_PROJECT = projects.mocks;

export default projects.shared;

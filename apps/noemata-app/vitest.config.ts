import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/node';

/**
 * The app's build-time configuration — the files beside `vite.config.ts`, not
 * the app itself.
 *
 * `src/**` is excluded rather than the include narrowed: the three projects
 * under it (browser, server, shared) own everything below `src/`, and
 * `mergeConfig` concatenates arrays — so narrowing `include` would add a glob
 * beside the inherited one and run those suites a second time, under this
 * project's name and the wrong environment.
 */
export default mergeConfig(config, {
  test: {
    name: '@noemata/noemata-app/build',
    exclude: ['src/**'],
  },
});

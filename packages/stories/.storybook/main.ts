import path from 'node:path';
import fs from 'node:fs';
import { defineMain } from '@storybook/react-vite/node';

/** Redirects `use_*` imports to a sibling `__mocks__` file when one exists. */
function storybookMockPlugin() {
  return {
    name: 'storybook-use-mocks',
    enforce: 'pre' as const,
    async resolveId(
      this: {
        resolve: (
          source: string,
          importer: string,
          options: { skipSelf: boolean },
        ) => Promise<{ id: string } | null>;
      },
      source: string,
      importer: string | undefined,
    ) {
      if (!importer) {
        return null;
      }

      const basename = path.basename(source);
      if (!basename.startsWith('use_')) {
        return null;
      }

      const resolved = await this.resolve(source, importer, { skipSelf: true });
      if (!resolved) {
        return null;
      }

      // Use the resolved path to retain the file extension.
      const realPath = resolved.id;
      const dir = path.dirname(realPath);
      const mockPath = path.join(dir, '__mocks__', path.basename(realPath));

      if (fs.existsSync(mockPath)) {
        return mockPath;
      }

      return null;
    },
  };
}

export default defineMain({
  framework: '@storybook/react-vite',
  staticDirs: [
    { from: '../../../packages/docs', to: '/docs' },
    { from: '../../../apps/noemata-app/src/browser/public', to: '/' },
  ],
  stories: [
    { directory: '../../../packages', files: '**/*.stories.@(js|jsx|mjs|ts|tsx)' },
    { directory: '../../../packages', files: '**/stories/**/*.mdx' },
    { directory: '../../../apps', files: '**/*.stories.@(js|jsx|mjs|ts|tsx)' },
    { directory: '../../../apps', files: '**/stories/**/*.mdx' },
  ],
  addons: [
    import.meta.resolve('@storybook/addon-a11y'),
    import.meta.resolve('@storybook/addon-onboarding'),
  ],
  async viteFinal(config) {
    config.plugins ??= [];
    config.plugins.push(storybookMockPlugin());
    config.build ??= {};
    config.build.rolldownOptions ??= {};
    // Rolldown warns once per dependency module that starts with `"use client"`,
    // about 1,000 times per build. The directive has no effect in a client bundle.
    const onLog: typeof config.build.rolldownOptions.onLog = (level, log, handler) => {
      if (log.code !== 'MODULE_LEVEL_DIRECTIVE') {
        handler(level, log);
      }
    };
    config.build.rolldownOptions.onLog = onLog;
    return config;
  },
});

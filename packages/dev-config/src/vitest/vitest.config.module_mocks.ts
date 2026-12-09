import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { mergeConfig, type ViteUserConfig } from 'vitest/config';

/** A `vi.mock` or `vi.doMock` call. */
const MODULE_MOCK = /\bvi\.(?:mock|doMock)\(/;

/** The unit test projects for files with and without module mocks. */
export interface ModuleMockProjects {
  /** Project `name`: test files without module mocks, in shared workers. */
  shared: ViteUserConfig;
  /** Project `<name>/mocks`: test files with module mocks, in isolated workers. */
  mocks: ViteUserConfig;
}

/**
 * Creates separate unit test projects for files under `dir` that do and do not
 * call `vi.mock` or `vi.doMock`. Export `shared` from the package's
 * `vitest.config.ts` and `mocks` from `vitest.mocks.config.ts`.
 *
 * Vitest workers retain evaluated modules across files. A mock can affect a
 * later file, and a mocked file can reuse an importer evaluated before the
 * mock.
 */
export function moduleMockProjects(
  config: ViteUserConfig,
  { name, dir }: { name: string; dir: string },
): ModuleMockProjects {
  const mockFiles = globSync('**/*.test.{ts,tsx}', {
    cwd: dir,
    exclude: (entry) => path.basename(entry) === 'node_modules',
  })
    .filter(
      (file) =>
        !file.includes('.integration.test.') &&
        MODULE_MOCK.test(readFileSync(path.join(dir, file), 'utf8')),
    )
    // Vitest matches `include` and `exclude` patterns against paths with `/`.
    .map((file) => file.split(path.sep).join('/'));
  return {
    shared: mergeConfig(config, { test: { name, exclude: mockFiles } }),
    // `mergeConfig` concatenates `include` arrays, so the files replace the
    // inherited `include` before the merge.
    mocks: mergeConfig(
      { ...config, test: { ...config.test, include: mockFiles } },
      { test: { name: `${name}/mocks`, isolate: true } },
    ),
  };
}

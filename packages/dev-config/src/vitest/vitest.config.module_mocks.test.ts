import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { moduleMockProjects } from './vitest.config.module_mocks.ts';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'module-mocks-'));
  const files: Record<string, string> = {
    'plain.test.ts': "it('runs', () => {});\n",
    'nested/mock.test.ts': "vi.mock('./dependency.ts');\n",
    'nested/deeper/do_mock.test.tsx': "vi.doMock('./dependency.ts');\n",
    'mocked.integration.test.ts': "vi.mock('./dependency.ts');\n",
    'node_modules/package/mocked.test.ts': "vi.mock('./dependency.ts');\n",
  };
  await Promise.all(
    Object.entries(files).map(async ([file, code]) => {
      await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await writeFile(path.join(dir, file), code);
    }),
  );
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it('runs unit test files with module mocks in a separate isolated project', () => {
  const projects = moduleMockProjects(
    { test: { include: ['**/*.test.ts'], isolate: false } },
    { name: 'package', dir },
  );
  expect({
    shared: { ...projects.shared.test, exclude: projects.shared.test?.exclude?.toSorted() },
    mocks: { ...projects.mocks.test, include: projects.mocks.test?.include?.toSorted() },
  }).toEqual({
    shared: {
      name: 'package',
      include: ['**/*.test.ts'],
      isolate: false,
      exclude: ['nested/deeper/do_mock.test.tsx', 'nested/mock.test.ts'],
    },
    mocks: {
      name: 'package/mocks',
      include: ['nested/deeper/do_mock.test.tsx', 'nested/mock.test.ts'],
      isolate: true,
    },
  });
});

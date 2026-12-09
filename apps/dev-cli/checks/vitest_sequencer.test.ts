import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

interface SequencedFile {
  moduleId: string;
  project: { name: string; config: { environment: string; sequence: { groupOrder: number } } };
}

const rootDir = path.resolve(import.meta.dirname, '../../..');
const sequencerModulePath = path.join(rootDir, 'vitest.sequencer.ts');
const { orderTestFiles, shuffleFiles, shufflesFiles, testFileEnvironment } = (await import(
  /* @vite-ignore */ sequencerModulePath
)) as {
  orderTestFiles: (
    files: readonly { file: SequencedFile; duration: number; environment: string }[],
  ) => SequencedFile[];
  shuffleFiles: <File>(files: readonly File[], seed: number) => File[];
  shufflesFiles: (config: { cliOptions: { sequence?: { shuffle?: unknown } } }) => boolean;
  testFileEnvironment: (file: SequencedFile) => Promise<string>;
};

/** Creates a file specification with its cached duration and environment. */
function timed(
  project: string,
  moduleId: string,
  duration: number,
  options: { environment?: string; projectEnvironment?: string; groupOrder?: number } = {},
) {
  const projectEnvironment = options.projectEnvironment ?? 'node';
  return {
    file: {
      moduleId,
      project: {
        name: project,
        config: {
          environment: projectEnvironment,
          sequence: { groupOrder: options.groupOrder ?? 0 },
        },
      },
    },
    duration,
    environment: options.environment ?? projectEnvironment,
  };
}

const order = (files: ReturnType<typeof timed>[]): string[] =>
  orderTestFiles(files).map(({ project, moduleId }) => `${project.name}:${moduleId}`);

it('starts the project with the slowest file first and keeps the order within a project', () => {
  expect(
    order([
      timed('alpha', 'a1.test.ts', 300),
      timed('alpha', 'a2.test.ts', 200),
      timed('beta', 'b1.test.ts', 5000),
      timed('beta', 'b2.test.ts', 10),
      timed('gamma', 'g1.test.ts', 300),
    ]),
  ).toEqual([
    'beta:b1.test.ts',
    'beta:b2.test.ts',
    'alpha:a1.test.ts',
    'alpha:a2.test.ts',
    'gamma:g1.test.ts',
  ]);
});

it('keeps the input order of projects without cached durations', () => {
  expect(
    order([
      timed('alpha', 'a1.test.ts', 0),
      timed('beta', 'b1.test.ts', 0),
      timed('beta', 'b2.test.ts', 0),
    ]),
  ).toEqual(['alpha:a1.test.ts', 'beta:b1.test.ts', 'beta:b2.test.ts']);
});

it("runs a project's files with other environments last, grouped by environment", () => {
  const browser = { projectEnvironment: 'happy-dom' };
  expect(
    order([
      timed('browser', 'jsdom_slow.test.ts', 900, { ...browser, environment: 'jsdom' }),
      timed('browser', 'own_slow.test.ts', 800, browser),
      timed('browser', 'node.test.ts', 700, { ...browser, environment: 'node' }),
      timed('browser', 'jsdom_fast.test.ts', 600, { ...browser, environment: 'jsdom' }),
      timed('browser', 'own_fast.test.ts', 500, browser),
      timed('alpha', 'a1.test.ts', 100),
    ]),
  ).toEqual([
    'browser:own_slow.test.ts',
    'browser:own_fast.test.ts',
    'browser:jsdom_slow.test.ts',
    'browser:jsdom_fast.test.ts',
    'browser:node.test.ts',
    'alpha:a1.test.ts',
  ]);
});

it('orders projects by sequence.groupOrder before durations', () => {
  expect(
    order([timed('alpha', 'a1.test.ts', 10), timed('beta', 'b1.test.ts', 5000, { groupOrder: 1 })]),
  ).toEqual(['alpha:a1.test.ts', 'beta:b1.test.ts']);
});

it("shuffles files in the order of Vitest's random sequencer for the seed", () => {
  // The expected orders come from Vitest 5's `shuffle` for the same seeds.
  const files = ['a', 'b', 'c', 'd', 'e', 'f'];
  expect({
    11: shuffleFiles(files, 11),
    42: shuffleFiles(files, 42),
    1795790000000: shuffleFiles(files, 1795790000000),
    unchanged: files,
  }).toEqual({
    11: ['d', 'e', 'f', 'c', 'b', 'a'],
    42: ['c', 'f', 'd', 'a', 'b', 'e'],
    1795790000000: ['e', 'c', 'b', 'f', 'a', 'd'],
    unchanged: ['a', 'b', 'c', 'd', 'e', 'f'],
  });
});

it('shuffles files for --sequence.shuffle and --sequence.shuffle.files only', () => {
  const shuffles = (shuffle: unknown) => shufflesFiles({ cliOptions: { sequence: { shuffle } } });
  expect({
    unset: shufflesFiles({ cliOptions: {} }),
    shuffle: shuffles(true),
    files: shuffles({ files: true }),
    tests: shuffles({ tests: true }),
    off: shuffles(false),
  }).toEqual({ unset: false, shuffle: true, files: true, tests: false, off: false });
});

it("gives a file that no longer exists its project's environment", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vitest-sequencer-'));
  try {
    const jsdom = path.join(directory, 'jsdom.test.ts');
    await writeFile(jsdom, '// @vitest-environment jsdom\n');
    const environment = (moduleId: string) =>
      testFileEnvironment(timed('browser', moduleId, 0, { projectEnvironment: 'happy-dom' }).file);
    expect({
      docblock: await environment(jsdom),
      missing: await environment(path.join(directory, 'removed.test.ts')),
    }).toEqual({ docblock: 'jsdom', missing: 'happy-dom' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

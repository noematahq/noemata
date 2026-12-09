import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { BaseSequencer, type ResolvedConfig, type TestSpecification } from 'vitest/node';

/** Matches a Vitest or Jest environment docblock. */
const ENVIRONMENT_DOCBLOCK = /@(?:vitest|jest)-environment\s+([\w-]+)\b/;

/** Test specification fields used by {@link orderTestFiles}. */
export interface SequencedFile {
  readonly moduleId: string;
  readonly project: {
    readonly name: string;
    readonly config: {
      readonly environment: string;
      readonly sequence: { readonly groupOrder: number };
    };
  };
}

/** A test file with its cached duration and environment. */
export interface TimedFile<File extends SequencedFile> {
  readonly file: File;
  /** Zero when the results cache has no entry for the file. */
  readonly duration: number;
  readonly environment: string;
}

/**
 * Orders projects by their slowest cached test file, then groups each
 * project's files by environment while preserving Vitest's order within each
 * group. Files using the project's configured environment come first.
 *
 * @public `vitest_sequencer.test.ts` imports it by computed path.
 */
export function orderTestFiles<File extends SequencedFile>(
  files: readonly TimedFile<File>[],
): File[] {
  const slowestFile = new Map<string, number>();
  for (const { file, duration } of files) {
    const name = file.project.name;
    slowestFile.set(name, Math.max(slowestFile.get(name) ?? 0, duration));
  }
  const slowest = ({ file }: TimedFile<File>): number => slowestFile.get(file.project.name)!;
  const ownEnvironment = ({ file, environment }: TimedFile<File>): number =>
    Number(environment === file.project.config.environment);
  // `toSorted` is stable, so files with equal keys keep Vitest's order.
  return files
    .toSorted(
      (a, b) =>
        a.file.project.config.sequence.groupOrder - b.file.project.config.sequence.groupOrder ||
        slowest(b) - slowest(a) ||
        compareStrings(a.file.project.name, b.file.project.name) ||
        ownEnvironment(b) - ownEnvironment(a) ||
        compareStrings(a.environment, b.environment),
    )
    .map(({ file }) => file);
}

/**
 * Whether the command line requests random file order with
 * `--sequence.shuffle` or `--sequence.shuffle.files`.
 *
 * @public `vitest_sequencer.test.ts` imports it by computed path.
 */
export function shufflesFiles(config: Pick<ResolvedConfig, 'cliOptions'>): boolean {
  const shuffle = config.cliOptions.sequence?.shuffle;
  return typeof shuffle === 'object' ? shuffle.files === true : shuffle === true;
}

/**
 * Returns files in Vitest's random order for `seed`.
 *
 * @public `vitest_sequencer.test.ts` imports it by computed path.
 */
export function shuffleFiles<File>(files: readonly File[], seed: number): File[] {
  const shuffled = [...files];
  let next = seed;
  for (let length = shuffled.length; length > 0; next++) {
    const x = Math.sin(next) * 1e4;
    const index = Math.floor((x - Math.floor(x)) * length--);
    [shuffled[length], shuffled[index]] = [shuffled[index]!, shuffled[length]!];
  }
  return shuffled;
}

/**
 * Orders files by cached duration and environment, or uses Vitest's seeded
 * random order when file shuffling is enabled.
 */
export class WorkerReuseSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    if (shufflesFiles(this.ctx.config)) {
      return shuffleFiles(files, this.ctx.config.sequence.seed);
    }
    const sorted = await super.sort(files);
    const environments = await Promise.all(sorted.map(testFileEnvironment));
    return orderTestFiles(
      sorted.map((file, index) => ({
        file,
        duration: this.cachedDuration(file),
        environment: environments[index]!,
      })),
    );
  }

  private cachedDuration(file: TestSpecification): number {
    const key = `${file.project.name}:${path.relative(this.ctx.config.root, file.moduleId)}`;
    return this.ctx.cache.getFileTestResults(key)?.duration ?? 0;
  }
}

/**
 * Returns the file's docblock environment, or its project's configured
 * environment when no docblock is present.
 *
 * @public `vitest_sequencer.test.ts` imports it by computed path.
 */
export async function testFileEnvironment(file: SequencedFile): Promise<string> {
  // Vitest uses the project environment when a listed file has been removed.
  const code = await readFile(file.moduleId, 'utf8').catch(() => '');
  return ENVIRONMENT_DOCBLOCK.exec(code)?.[1] ?? file.project.config.environment;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

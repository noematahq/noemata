import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import { ProductBuildError } from '../product_errors.ts';

/**
 * Files whose mtime is watched in addition to the source trees: build config
 * shapes the bundle without living in one.
 */
const EXTRA_SOURCES = ['apps/noemata-app/vite.config.ts', 'apps/noemata-app/build_server.ts'];

/** Extensions that end up in a bundle; everything else can't invalidate one. */
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.css', '.json']);

/**
 * Files that sit among the sources but can never reach a bundle: generated
 * `tsconfig*.json` (`pnpm install` rewrites them, including copies nested
 * inside `src`) and tests (nothing a bundle contains imports them).
 */
const IGNORED_FILES = /^tsconfig(\..*)?\.json$|\.(test|spec)\.tsx?$/;

/** Whether a file's mtime should count towards build staleness. */
export function isWatchedSource(fileName: string): boolean {
  return SOURCE_EXTENSIONS.has(path.extname(fileName)) && !IGNORED_FILES.test(fileName);
}

/**
 * The `src` trees compiled into the bundles.
 *
 * `src`-only: package roots carry generated build metadata — `tsconfig.build.json`
 * is rewritten by every `pnpm install` — which would otherwise read as a source
 * change on nearly every run.
 */
async function sourceRoots(): Promise<string[]> {
  const packages = await readdir(path.join(ROOT_DIR, 'packages'), { withFileTypes: true }).catch(
    () => [],
  );
  return [
    path.join(ROOT_DIR, 'apps/noemata-app/src'),
    ...packages
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(ROOT_DIR, 'packages', entry.name, 'src')),
    ...EXTRA_SOURCES.map((file) => path.join(ROOT_DIR, file)),
  ];
}

/** The newest of a set of optional timestamps. */
function latest(values: readonly (number | null)[]): number | null {
  return values.reduce<number | null>(
    (newest, value) => (value !== null && (newest === null || value > newest) ? value : newest),
    null,
  );
}

/** Newest mtime (epoch ms) across the given files and directory trees. */
async function newestMs(targets: readonly string[]): Promise<number | null> {
  const visit = async (target: string): Promise<number | null> => {
    const info = await stat(target).catch(() => null);
    if (info === null) {
      return null;
    }
    if (!info.isDirectory()) {
      return info.mtimeMs;
    }
    const entries = await readdir(target, { withFileTypes: true }).catch(() => []);
    return latest(
      await Promise.all(
        entries
          .filter((entry) => entry.isDirectory() || isWatchedSource(entry.name))
          .map((entry) => visit(path.join(target, entry.name))),
      ),
    );
  };
  return latest(await Promise.all(targets.map(visit)));
}

/**
 * When the production build finished, or `null` when there isn't one.
 *
 * The server bundle is the marker: `pnpm build` runs `build:client` then
 * `build:server`, so it lands after every client asset — including the
 * `.br`/`.gz` artifacts the client build's compression pass emits last.
 * Resolved through the app's own `./server-bundle` export rather than a
 * hand-copied path.
 */
async function buildFinishedMs(): Promise<number | null> {
  let bundle: string;
  try {
    bundle = fileURLToPath(import.meta.resolve('@noemata/noemata-app/server-bundle'));
  } catch {
    return null;
  }
  const info = await stat(bundle).catch(() => null);
  return info?.mtimeMs ?? null;
}

/** Why the build needs redoing, or `null` when it is current. */
export function describeStaleness(
  buildFinished: number | null,
  newestSource: number | null,
): string | null {
  if (buildFinished === null) {
    return 'no production build found';
  }
  if (newestSource === null || newestSource <= buildFinished) {
    return null;
  }
  return `sources are ${Math.round((newestSource - buildFinished) / 1000)}s newer than the build`;
}

/**
 * Make sure the production build exists and is newer than the sources it is
 * built from, rebuilding when it isn't.
 *
 * Benchmarking a stale bundle silently measures the wrong code, which is worse
 * than not running at all — the numbers look valid. mtimes also move for
 * innocent reasons (a `git checkout` or rebase rewrites them), so a stale
 * verdict rebuilds rather than failing: a false positive costs one build, not a
 * blocked run. The rebuild's own output is trusted without re-checking, so a
 * source that keeps looking newer can't loop.
 *
 * @throws {ProductBuildError} when the rebuild fails.
 */
export async function ensureFreshBuild(log: (message: string) => void): Promise<void> {
  const [buildFinished, newestSource] = await Promise.all([
    buildFinishedMs(),
    sourceRoots().then(newestMs),
  ]);
  const staleness = describeStaleness(buildFinished, newestSource);
  if (staleness === null) {
    log('production build is up to date');
    return;
  }

  log(`${staleness} — rebuilding…`);
  try {
    await execa('pnpm', ['--filter', '@noemata/noemata-app', 'build'], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
    });
  } catch (cause) {
    throw new ProductBuildError({ product: 'noemata', detail: staleness, cause });
  }
}

import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { format, resolveConfig } from 'prettier';
import { CHUNK_DIR } from '@noemata/dev-config/util/esbuild_node_bundle.ts';
import { changedFiles } from './affected_test_files.mts';
import { createBuildDecider, type BuildDecision } from './build_inputs.mts';
import { execOpts, rootDir } from './check_context.mts';
import {
  DISTRIBUTION_SNAPSHOT,
  recordedSizes,
  SIZE_TOLERANCE_PERCENT,
} from './distribution_snapshot.mts';

/**
 * Build the distributable and record its sizes and runtime dependencies in a snapshot.
 *
 * The build must produce loadable bundles, and the snapshot tracks their sizes
 * and the packages the published manifest declares. A dependency left external
 * can increase the package size installed by `npm install noemata` without
 * triggering another check.
 *
 * Runs in the pre-push gate instead of `pnpm all` because the build takes about
 * 20 seconds and would dominate the inner loop.
 *
 * The snapshot is rewritten by default and checked for drift under `--check`.
 * The pre-push gate commits snapshot changes so reviewers can inspect them.
 * The `runtime_dependencies` list is exact because it determines which
 * packages `npm install noemata` installs. A recorded size changes only when
 * the measured size differs by more than {@link SIZE_TOLERANCE_PERCENT}.
 *
 * `--changed=<ref>` skips the build when no declared build input, entry point,
 * imported module, or full-run trigger differs from `<ref>` (see
 * {@link createBuildDecider}). The pre-push gate passes `<ref>` when it has a
 * valid build snapshot.
 */
const SNAPSHOT_PATH = path.join(rootDir, DISTRIBUTION_SNAPSHOT);

const APP_BUILD_DIR = path.join(rootDir, 'apps/noemata-app/.build');
const DIST_DIR = path.join(rootDir, 'apps/noemata-cli/.build/dist');

interface DistributionSnapshot {
  readonly about: string;
  readonly sizes: Readonly<Record<string, string>>;
  readonly runtime_dependencies: readonly string[];
}

/** Total size of a directory tree, in bytes. */
async function treeSize(dir: string): Promise<number> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const sizes = await Promise.all(
    entries.map(async (entry) => {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return treeSize(target);
      }
      const info = await fs.stat(target);
      return info.size;
    }),
  );
  return sizes.reduce((total, size) => total + size, 0);
}

async function fileSize(file: string): Promise<number> {
  const info = await fs.stat(file);
  return info.size;
}

/** How much code a split build ships, and how much of it the entry point is. */
interface SplitBundleSize {
  /** The entry plus every chunk, which captures dependencies included in chunks. */
  readonly total: number;
  /** The entry alone, which the runtime parses when starting the program. */
  readonly entry: number;
}

/**
 * Measure a split build's entry and JavaScript files in its sibling `chunks/` directory.
 *
 * The total includes JavaScript chunks so dependencies moved out of the entry
 * remain counted. The entry size measures the code parsed at startup. Source
 * maps are excluded because `vendorApp` removes them before publishing.
 */
async function splitBundleSize(entryFile: string): Promise<SplitBundleSize> {
  const chunkDir = path.join(path.dirname(entryFile), CHUNK_DIR);
  const chunks = await fs.readdir(chunkDir).catch(() => []);
  const [entry, ...chunkSizes] = await Promise.all([
    fileSize(entryFile),
    ...chunks
      .filter((name) => /\.[cm]?js$/.test(name))
      .map((name) => fileSize(path.join(chunkDir, name))),
  ]);
  return { total: chunkSizes.reduce((sum, size) => sum + size, entry), entry };
}

function runBuild(): void {
  const result = spawnSync('pnpm', ['cli:dist'], execOpts);
  if (result.status !== 0) {
    process.stderr.write('\nThe distributable build failed; snapshot not updated.\n');
    process.exit(result.status ?? 1);
  }
}

/** The build's sizes in bytes, and the packages its manifest declares. */
interface Measurement {
  readonly sizes: Readonly<Record<string, number>>;
  readonly runtime_dependencies: readonly string[];
}

async function measure(): Promise<Measurement> {
  const manifest = JSON.parse(await fs.readFile(path.join(DIST_DIR, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };

  const [server, cli, clientAssets, publishedPackage] = await Promise.all([
    splitBundleSize(path.join(APP_BUILD_DIR, 'server/start.mjs')),
    splitBundleSize(path.join(DIST_DIR, 'main.js')),
    treeSize(path.join(APP_BUILD_DIR, 'client')),
    treeSize(DIST_DIR),
  ]);

  return {
    sizes: {
      server_bundle: server.total,
      server_boot_entry: server.entry,
      cli_bundle: cli.total,
      cli_boot_entry: cli.entry,
      client_assets: clientAssets,
      published_package: publishedPackage,
    },
    runtime_dependencies: Object.keys(manifest.dependencies ?? {}).sort(),
  };
}

/** Return measured sizes, preserving recorded values within the tolerance. */
function snapshot(
  measurement: Measurement,
  recorded: Readonly<Record<string, string>>,
): DistributionSnapshot {
  return {
    about:
      'Generated by apps/dev-cli/checks/build_check.mts — do not edit. ' +
      'Every package in runtime_dependencies is installed by `npm install noemata`; ' +
      'everything else the bundles reach is inlined. See UNBUNDLABLE_PACKAGES. ' +
      'A *_bundle size is an entry plus its chunks; the matching *_boot_entry is ' +
      'the size of the entry file parsed at startup. ' +
      `A recorded size changes when the measured build size differs by more than ${SIZE_TOLERANCE_PERCENT}%.`,
    sizes: recordedSizes(measurement.sizes, recorded),
    runtime_dependencies: measurement.runtime_dependencies,
  };
}

/**
 * Formatted through Prettier with the repo's config, so the written file is
 * byte-identical to what the prettier check expects (which runs before this one
 * and so never sees this output).
 */
async function render(snapshot: DistributionSnapshot): Promise<string> {
  const config = await resolveConfig(SNAPSHOT_PATH);
  return format(JSON.stringify(snapshot, null, 2), { ...config, filepath: SNAPSHOT_PATH });
}

/** Read recorded sizes, returning an empty object when the file is missing or invalid JSON. */
function readRecordedSizes(current: string | null): Readonly<Record<string, string>> {
  if (current === null) {
    return {};
  }
  try {
    return (JSON.parse(current) as Partial<DistributionSnapshot>).sizes ?? {};
  } catch {
    return {};
  }
}

/** Decides whether to build for `--changed=<ref>`. */
function decideBuildSince(ref: string): BuildDecision {
  const changed = changedFiles(ref);
  return changed === undefined
    ? { build: 'git could not list the changed files' }
    : createBuildDecider()(changed);
}

const changedArg = process.argv.find((arg) => arg.startsWith('--changed='));
if (changedArg !== undefined) {
  const decision = decideBuildSince(changedArg.slice('--changed='.length));
  if ('skip' in decision) {
    process.stdout.write(`No build runs: ${decision.skip}.\n`);
    process.exit(0);
  }
  process.stdout.write(`Building: ${decision.build}.\n`);
}

runBuild();

const current = await fs.readFile(SNAPSHOT_PATH, 'utf8').catch(() => null);
const rendered = await render(snapshot(await measure(), readRecordedSizes(current)));

if (current === rendered) {
  process.stdout.write(`Distribution snapshot up to date: ${path.basename(SNAPSHOT_PATH)}\n`);
  process.exit(0);
}

if (process.argv.includes('--check')) {
  process.stderr.write(
    `\nDistribution snapshot drift in ${path.relative(rootDir, SNAPSHOT_PATH)} ` +
      `(${current === null ? 'file is missing' : 'on-disk content is stale'}).\n` +
      'Run `pnpm build:snapshot` and commit the result.\n\nExpected:\n' +
      `${rendered}\n`,
  );
  process.exit(1);
}

await fs.writeFile(SNAPSHOT_PATH, rendered, 'utf8');
process.stdout.write(`Wrote distribution snapshot: ${path.relative(rootDir, SNAPSHOT_PATH)}\n`);

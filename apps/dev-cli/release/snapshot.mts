import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { snapshotVersion } from './snapshot_version.mts';

/**
 * Publish snapshot ("canary") releases of `noemata` and the other published
 * `@noemata/*` packages.
 *
 * Each package's snapshot version is a prerelease of the release its branch
 * leads to, with a `-<tag>-<commit>` suffix: the next minor after the version
 * in `package.json`, or the next patch on a `release/<major>.<minor>` branch
 * (`snapshot_version.mts`). A package at `0.2.0` on `main` is published as
 * `0.3.0-canary-<sha>`. Pending changesets do not affect the snapshot version.
 *
 * `noemata`, `@noemata/integration-sdk`, and `@noemata/demo` share a version
 * through the `fixed` group in `.changeset/config.json`. The other packages
 * have independent versions. This script publishes every package in
 * `PUBLISHABLE` with the same `-<tag>-<commit>` suffix and the `canary`
 * dist-tag. The `beforePacking` hook in `.pnpmfile.mjs` sets each integration
 * package's compatibility upper bound to the next breaking version after the
 * Noemata version, which admits the canary.
 *
 * Publishing runs `pnpm --filter <name> publish --tag <tag> --no-git-checks`
 * per package in dependency order (integrations first, then `noemata`) rather
 * than routing through `changeset publish`. The `internalPublish` helper in
 * `@changesets/cli` reads `json.error.summary` from the JSON `pnpm publish`
 * writes to stderr on failure, and pnpm does not set that field, so any 403
 * (auth, "already published", …) crashes the run with a `TypeError: Cannot
 * read properties of undefined (reading 'includes')` before the real npm
 * error reaches the terminal. Iterating per package surfaces the pnpm/npm
 * error verbatim.
 *
 * It is published under a dedicated dist-tag — never `latest`, so a plain
 * `npm i noemata` is unaffected and consumers opt in with `noemata@<tag>`.
 * `pnpm publish` rewrites the `workspace:*` link `noemata` holds on
 * `@noemata/integration-docker` to the concrete stamped version, so a canary
 * install resolves to the matching canary of each integration.
 *
 * Stamping the version mutates each `package.json` (which `prepack` →
 * `build:dist`/`build` then embeds in the published bundle). Those mutations
 * are throwaway and must never be committed, so this script refuses to run on
 * a dirty tree and hard-restores the tree to HEAD once publishing finishes
 * (or fails) — leaving you exactly where you started, with the canary live on
 * npm.
 *
 * Usage: `pnpm release:snapshot [tag] [--dry-run]` (tag defaults to `canary`).
 *
 * With `--dry-run`, each package's version is stamped and its tarball is built
 * and packed exactly as for a real publish, but nothing is uploaded to npm —
 * useful for confirming the computed snapshot version and the tarball contents.
 * The tree is restored afterwards either way.
 */

interface PublishablePackage {
  /** Package name as published on npm — passed to `pnpm --filter`. */
  name: string;
  /** Workspace-relative path to the package's manifest. */
  manifestPath: string;
  /** Workspace-relative path to the package's directory (for `git clean`). */
  dir: string;
}

/**
 * The packages this script snapshots, in publish order — dependencies before
 * their dependents, so `noemata` is not published before its integration
 * dependencies are available on the registry.
 */
const PUBLISHABLE: readonly PublishablePackage[] = [
  {
    name: '@noemata/integration-sdk',
    manifestPath: 'packages/integration-sdk/package.json',
    dir: 'packages/integration-sdk',
  },
  {
    name: '@noemata/integration-docker',
    manifestPath: 'packages/integration-docker/package.json',
    dir: 'packages/integration-docker',
  },
  {
    name: '@noemata/integrations',
    manifestPath: 'packages/integrations/package.json',
    dir: 'packages/integrations',
  },
  {
    name: '@noemata/vitest-instrumentation',
    manifestPath: 'packages/instrumentations/vitest/package.json',
    dir: 'packages/instrumentations/vitest',
  },
  { name: '@noemata/demo', manifestPath: 'packages/demo/package.json', dir: 'packages/demo' },
  { name: 'noemata', manifestPath: 'apps/noemata-cli/package.json', dir: 'apps/noemata-cli' },
];

const rootDir = path.resolve(import.meta.dirname, '../../..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const tag = args.find((arg) => !arg.startsWith('--')) ?? 'canary';

if (tag === 'latest') {
  throw new Error('Refusing to snapshot under the `latest` dist-tag; use `pnpm release` for that.');
}
if (!/^[a-z0-9][a-z0-9._-]*$/i.test(tag)) {
  throw new Error(`Invalid dist-tag \`${tag}\`: use letters, digits, \`.\`, \`-\`, or \`_\`.`);
}

function git(...gitArgs: string[]): string {
  return execFileSync('git', gitArgs, { cwd: rootDir, encoding: 'utf8' }).trim();
}

function assertCleanTree(): void {
  const status = git('status', '--porcelain');
  if (status !== '') {
    throw new Error(
      'Working tree is not clean. `release:snapshot` rewrites versions and then ' +
        'restores the tree with `git reset --hard`, which would discard your ' +
        `uncommitted changes. Commit or stash them first.\n\n${status}`,
    );
  }
}

/**
 * Undo the throwaway version stamps and clear anything `prepack` wrote to the
 * package directories. The clean-tree guard guarantees `reset --hard` only
 * ever discards the snapshot version bumps — never the user's own work.
 */
function restoreTree(): void {
  git('reset', '--hard');
  git('clean', '-fd', ...PUBLISHABLE.map((p) => p.dir));
}

function readVersion(manifestPath: string): { manifest: string; version: string } {
  const manifest = readFileSync(path.join(rootDir, manifestPath), 'utf8');
  const { version } = JSON.parse(manifest) as { version: string };
  return { manifest, version };
}

function stampVersion(manifestPath: string, manifest: string, from: string, to: string): void {
  writeFileSync(
    path.join(rootDir, manifestPath),
    manifest.replace(`"version": "${from}"`, `"version": "${to}"`),
  );
}

assertCleanTree();

const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const commit = git('rev-parse', 'HEAD');
const manifests = PUBLISHABLE.map((p) => {
  const released = readVersion(p.manifestPath);
  return {
    ...p,
    ...released,
    snapshot: snapshotVersion({ version: released.version, branch, tag, commit }),
  };
});

try {
  for (const m of manifests) {
    stampVersion(m.manifestPath, m.manifest, m.version, m.snapshot);
  }

  process.stdout.write(
    `\n${dryRun ? '[dry-run] would publish' : 'Publishing'} ${PUBLISHABLE.length} packages under dist-tag \`${tag}\`:\n` +
      manifests.map((m) => `  ${m.name}@${m.snapshot}`).join('\n') +
      '\n',
  );

  const publishFlags = ['publish', '--tag', tag, '--no-git-checks'];
  if (dryRun) {
    publishFlags.push('--dry-run');
  }
  for (const p of PUBLISHABLE) {
    execFileSync('pnpm', ['--filter', p.name, ...publishFlags], {
      cwd: rootDir,
      stdio: 'inherit',
    });
  }
} finally {
  restoreTree();
}

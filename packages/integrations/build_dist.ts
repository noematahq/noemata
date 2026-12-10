import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readWorkspaceReleaseVersions,
  withIntegrationRanges,
} from '@noemata/dev-config/util/integration_ranges.ts';
import { readCatalog } from '@noemata/dev-config/util/read_catalog.ts';
import { emitWithTsc } from '@noemata/dev-config/util/tsc_emit.ts';
import { docsContentDir } from '@noemata/docs/node/docs_content_dir.ts';
import { type IntegrationPackage, parseIntegrationPackage } from '@noemata/integration-sdk';

const packageDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(packageDir, '../..');

function resolveRange(name: string, range: string, catalog: Record<string, string>): string {
  if (range === 'catalog:') {
    const version = catalog[name];
    if (version === undefined) {
      throw new Error(`${name} is not in the pnpm catalog`);
    }
    return version;
  }
  const workspace = /^workspace:([~^*])$/.exec(range);
  if (workspace) {
    const manifest = fileURLToPath(import.meta.resolve(`${name}/package.json`));
    const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version: string };
    return workspace[1] === '*' ? version : `${workspace[1]}${version}`;
  }
  return range;
}

function resolveRanges(
  ranges: Record<string, string> | undefined,
  catalog: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(ranges ?? {}).map(([name, range]) => [name, resolveRange(name, range, catalog)]),
  );
}

/** Builds publishable exports and omits TypeScript entries without emitted JavaScript. */
function publishedExports(
  exports: Record<string, string>,
  outDir: string,
): Record<string, unknown> {
  const published: [string, unknown][] = [];
  for (const [subpath, target] of Object.entries(exports)) {
    if (!target.endsWith('.ts')) {
      published.push([subpath, target]);
      continue;
    }
    const built = target.replace(/\.ts$/, '.js');
    if (existsSync(path.join(outDir, built))) {
      published.push([subpath, { types: target.replace(/\.ts$/, '.d.ts'), default: built }]);
    }
  }
  return Object.fromEntries(published);
}

/** Directory containing the core pack in the published integration package. */
const CORE_PACK_DIR = 'core';

/**
 * Copies integration assets, Noemata's docs, and the core pack into `outDir`.
 */
export function copyIntegrationAssets(
  pkg: IntegrationPackage,
  sourceDir: string,
  outDir: string,
): void {
  for (const { manifest } of pkg.integrations) {
    for (const asset of [manifest.frames, manifest.skills, manifest.settings]) {
      if (asset !== null) {
        cpSync(path.join(sourceDir, asset), path.join(outDir, asset), { recursive: true });
      }
    }
  }
  const noemata = pkg.integrations.find(({ id }) => id === 'noemata');
  if (!noemata || noemata.manifest.frames === null) {
    throw new Error(`${pkg.packageName} ships no "noemata" frame pack to merge the docs into`);
  }
  cpSync(docsContentDir, path.join(outDir, noemata.manifest.frames), { recursive: true });
  // The CLI installs the core pack from the integration package distribution.
  cpSync(path.join(sourceDir, CORE_PACK_DIR), path.join(outDir, CORE_PACK_DIR), {
    recursive: true,
  });
}

/** Builds the publishable integration package in `outDir`. */
export async function buildDist(outDir: string): Promise<void> {
  const packageJson = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as {
    name: string;
    version: string;
    description: string;
    keywords: string[];
    author: string;
    license: string;
    homepage: string;
    repository: Record<string, string>;
    bugs: string;
    exports: Record<string, string>;
    noemata: { compatibility?: unknown };
    peerDependencies?: Record<string, string>;
    dependencies?: Record<string, string>;
  };
  const pkg = parseIntegrationPackage(packageJson);
  emitWithTsc({ packageDir, outDir });
  copyIntegrationAssets(pkg, packageDir, outDir);

  const catalog = readCatalog(repoRoot);
  const published = withIntegrationRanges(
    {
      name: packageJson.name,
      version: packageJson.version,
      description: packageJson.description,
      keywords: packageJson.keywords,
      author: packageJson.author,
      license: packageJson.license,
      homepage: packageJson.homepage,
      repository: packageJson.repository,
      bugs: packageJson.bugs,
      type: 'module',
      exports: publishedExports(packageJson.exports, outDir),
      noemata: packageJson.noemata,
      peerDependencies: resolveRanges(packageJson.peerDependencies, catalog),
      dependencies: resolveRanges(packageJson.dependencies, catalog),
    },
    readWorkspaceReleaseVersions(repoRoot),
  );
  writeFileSync(path.join(outDir, 'package.json'), `${JSON.stringify(published, null, 2)}\n`);
  cpSync(path.join(packageDir, 'README.md'), path.join(outDir, 'README.md'));
  for (const file of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES']) {
    cpSync(path.join(repoRoot, file), path.join(outDir, file));
  }
}

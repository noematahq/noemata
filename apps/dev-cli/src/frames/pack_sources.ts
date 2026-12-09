import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseIntegrationPackage } from '@noemata/integration-sdk';

/** An authored pack file, with its installed workspace path and source contents. */
export interface PackSourceFile {
  /** Workspace path, as `noemata integration reinstall` installs it (`@frames/@opentelemetry/index.frame.json`). */
  path: string;
  /** Absolute path of the source file in the repository. */
  source: string;
  text: string;
}

const PACKAGES = new URL('../../../../packages/', import.meta.url);

/** The vendored integrations, whose packs install at `@frames/@<pack>/`. */
const INTEGRATIONS = new URL('integrations/', PACKAGES);

/** The `@noemata/docs` content tree installed alongside the `noemata` pack. */
const DOCS_CONTENT = new URL('docs/content/', PACKAGES);

/** The demo shop frames copied into `@frames/` by `noemata demo start`. */
const DEMO_FRAMES = new URL('demo/frames/', PACKAGES);

/** The Docker integration package; a package outside the vendored set installs at `@frames/<id>/`. */
const DOCKER_PACKAGE = new URL('integration-docker/', PACKAGES);

/** The file extensions the scan reads. */
const EXTENSIONS = ['.json', '.md'];

/**
 * Every `.json` and `.md` file of the shipped packs, keyed to the workspace
 * path the CLI installs it at. The mapping follows `shippedPackDir` and
 * `corePackEntries` in `apps/noemata-cli/src/init/`: a pack's `frames/`
 * directory lands at `@frames/@<pack>/`, the core pack's `@core/` at
 * `@frames/@core/`, its `+/` at `@frames/+/`, and the docs content tree at
 * `@frames/@noemata/` beside the `noemata` pack's own frames. The Docker
 * package's frames land at `@frames/<id>/`, as `packDir` in
 * `load_integrations.ts` places a package outside the vendored set, and the
 * demo frames at `@frames/`.
 */
export function packSourceFiles(): PackSourceFile[] {
  const files = new Map<string, PackSourceFile>();
  const collect = (dir: URL, prefix: string): void => {
    for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      if (
        file.split('/').includes('node_modules') ||
        !EXTENSIONS.some((ext) => file.endsWith(ext))
      ) {
        continue;
      }
      const source = fileURLToPath(new URL(file, dir));
      if (!statSync(source).isFile()) {
        continue;
      }
      const path = `${prefix}${file}`;
      const installed = files.get(path);
      if (installed !== undefined) {
        throw new Error(`${source} and ${installed.source} both install at ${path}`);
      }
      files.set(path, { path, source, text: readFileSync(source, 'utf8') });
    }
  };
  collect(new URL('core/@core/', INTEGRATIONS), '@frames/@core/');
  collect(new URL('core/+/', INTEGRATIONS), '@frames/+/');
  for (const pack of readdirSync(INTEGRATIONS).sort()) {
    const frames = new URL(`${pack}/frames/`, INTEGRATIONS);
    if (existsSync(frames)) {
      collect(frames, `@frames/@${pack}/`);
    }
  }
  for (const { id, manifest } of parseIntegrationPackage(
    JSON.parse(readFileSync(new URL('package.json', DOCKER_PACKAGE), 'utf8')),
  ).integrations) {
    if (manifest.frames !== null) {
      collect(new URL(`${manifest.frames}/`, DOCKER_PACKAGE), `@frames/${id}/`);
    }
  }
  collect(DEMO_FRAMES, '@frames/');
  collect(DOCS_CONTENT, '@frames/@noemata/');
  return [...files.values()];
}

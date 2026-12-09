import { existsSync, globSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const RESOLVE_SUFFIXES = ['', '.ts', '.tsx', '.mts', '.js', '.mjs', '/index.ts', '/index.tsx'];

type ExportsTarget = string | null | { [condition: string]: ExportsTarget };

interface WorkspacePackage {
  dir: string;
  exports: ExportsTarget | undefined;
}

function workspacePackages(
  rootDir: string,
  packageGlobs: readonly string[],
): Map<string, WorkspacePackage> {
  const packages = new Map<string, WorkspacePackage>();
  const manifests = globSync(
    packageGlobs.map((glob) => `${glob}/package.json`),
    { cwd: rootDir },
  );
  for (const manifestPath of manifests) {
    const manifest = JSON.parse(readFileSync(path.join(rootDir, manifestPath), 'utf8')) as {
      name?: string;
      exports?: ExportsTarget;
    };
    if (manifest.name !== undefined) {
      packages.set(manifest.name, {
        dir: path.join(rootDir, path.dirname(manifestPath)),
        exports: manifest.exports,
      });
    }
  }
  return packages;
}

/** Returns the export target for the first matching `import`, `node`, or `default` condition. */
function exportTargetPath(target: ExportsTarget | undefined): string | undefined {
  if (typeof target === 'string') {
    return target;
  }
  if (target === null || target === undefined) {
    return undefined;
  }
  for (const condition of ['import', 'node', 'default']) {
    if (condition in target) {
      return exportTargetPath(target[condition]);
    }
  }
  return undefined;
}

/**
 * Returns the targets of every condition except `types`, so that a `#` import
 * links to each implementation that a bundler or Node can select.
 */
function allTargetPaths(target: ExportsTarget | undefined): string[] {
  if (typeof target === 'string') {
    return [target];
  }
  if (target === null || target === undefined) {
    return [];
  }
  return Object.entries(target).flatMap(([condition, value]) =>
    condition === 'types' ? [] : allTargetPaths(value),
  );
}

/** Resolves `subpath` (`.` or `./…`) through a package's `exports` map. */
function resolveExport(pkg: WorkspacePackage, subpath: string): string | undefined {
  const { exports } = pkg;
  if (exports === undefined || exports === null) {
    return undefined;
  }
  if (typeof exports === 'string') {
    return subpath === '.' ? path.join(pkg.dir, exports) : undefined;
  }
  const exact = exportTargetPath(exports[subpath]);
  if (exact !== undefined) {
    return path.join(pkg.dir, exact);
  }
  let best: { prefix: string; suffix: string; target: string } | undefined;
  for (const [pattern, value] of Object.entries(exports)) {
    const star = pattern.indexOf('*');
    const target = exportTargetPath(value);
    if (star === -1 || target === undefined) {
      continue;
    }
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    const matches =
      subpath.length >= prefix.length + suffix.length &&
      subpath.startsWith(prefix) &&
      subpath.endsWith(suffix);
    if (matches && (best === undefined || prefix.length > best.prefix.length)) {
      best = { prefix, suffix, target };
    }
  }
  if (best === undefined) {
    return undefined;
  }
  const matched = subpath.slice(best.prefix.length, subpath.length - best.suffix.length);
  return path.join(pkg.dir, best.target.replaceAll('*', matched));
}

function existingFile(candidate: string): string | undefined {
  for (const suffix of RESOLVE_SUFFIXES) {
    const file = candidate + suffix;
    if (statSync(file, { throwIfNoEntry: false })?.isFile() === true) {
      return file;
    }
  }
  return undefined;
}

/** The `imports` map of a `package.json` and the directory its targets are relative to. */
interface ImportsScope {
  dir: string;
  imports: Record<string, ExportsTarget>;
}

/** What an import specifier resolves to. */
export type ImportResolution =
  /** One file, or one file per condition of a conditional `#` import. */
  | { files: string[] }
  /** A dependency outside the workspace. */
  | { external: true }
  /** A relative import, workspace package import or `#` import that names no file. */
  | { unresolved: true };

/** Workspace configuration for {@link createWorkspaceResolver}. */
export interface Workspace {
  /** Absolute path of the workspace root. */
  rootDir: string;
  /** Globs of the package directories, relative to `rootDir`, as in `pnpm-workspace.yaml`. */
  packageGlobs: readonly string[];
}

/**
 * Creates a resolver for absolute and relative file imports, workspace
 * package imports, and `#` imports. Package imports use each package's
 * `exports` map. A `#` import uses the `imports` map of the nearest
 * `package.json` above the importer, as Node does, and resolves to the target
 * of every condition.
 */
export function createWorkspaceResolver({
  rootDir,
  packageGlobs,
}: Workspace): (specifier: string, importer: string) => ImportResolution {
  const packages = workspacePackages(rootDir, packageGlobs);
  // The nearest `package.json` of each directory, cached because the files of a
  // package share it.
  const scopes = new Map<string, ImportsScope | null>();
  const importsScope = (dir: string): ImportsScope | null => {
    let scope = scopes.get(dir);
    if (scope === undefined) {
      const manifestPath = path.join(dir, 'package.json');
      if (existsSync(manifestPath)) {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
          imports?: Record<string, ExportsTarget>;
        };
        scope = { dir, imports: manifest.imports ?? {} };
      } else {
        const parent = path.dirname(dir);
        scope = parent === dir ? null : importsScope(parent);
      }
      scopes.set(dir, scope);
    }
    return scope;
  };
  // Cache candidate lookups because many imports repeat and each lookup probes several suffixes.
  const files = new Map<string, string | undefined>();
  const cachedFile = (candidate: string): string | undefined => {
    if (!files.has(candidate)) {
      files.set(candidate, existingFile(candidate));
    }
    return files.get(candidate);
  };
  return (specifier, importer) => {
    // Vite treats `?raw`, `?url`, and similar suffixes as loader instructions.
    const request = specifier.replace(/\?.*$/, '');
    let candidate: string | undefined;
    if (request.startsWith('#')) {
      const scope = importsScope(path.dirname(importer));
      const found =
        scope === null
          ? []
          : allTargetPaths(scope.imports[request]).map((target) =>
              cachedFile(path.join(scope.dir, target)),
            );
      return found.length === 0 || found.includes(undefined)
        ? { unresolved: true }
        : { files: found.filter((file) => file !== undefined) };
    } else if (request.startsWith('.')) {
      candidate = path.resolve(path.dirname(importer), request);
    } else if (path.isAbsolute(request)) {
      candidate = request;
    } else {
      const segments = request.split('/');
      const name = request.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]!;
      const pkg = packages.get(name);
      if (pkg === undefined) {
        return { external: true };
      }
      const subpath = request.slice(name.length);
      candidate = resolveExport(pkg, subpath === '' ? '.' : `.${subpath}`);
    }
    const file = candidate === undefined ? undefined : cachedFile(candidate);
    return file === undefined ? { unresolved: true } : { files: [file] };
  };
}

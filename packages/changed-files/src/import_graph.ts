import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { readModuleImports } from './module_imports.ts';
import { createWorkspaceResolver, type Workspace } from './workspace_resolver.ts';

/** An import of a workspace module that names no file. */
export interface UnresolvedImport {
  specifier: string;
  /** Absolute path of the importing module. */
  importer: string;
}

interface ImportGraphOptions {
  workspace: Workspace;
  /** Absolute paths of the modules to start from. */
  entries: readonly string[];
}

/** How far {@link ImportGraph.importersOf} follows importers. */
export type ImportDepth = 'direct' | 'transitive';

interface ImportersOptions {
  /**
   * Whether to follow imports that only type positions refer to. These imports
   * are absent at run time.
   */
  typeOnlyImports: boolean;
  /**
   * `direct` stops at the modules that import one of the files. `transitive`
   * continues through the importers of those modules.
   */
  depth: ImportDepth;
}

/** The import graph of workspace modules reachable from a set of entries. */
export interface ImportGraph {
  /**
   * Returns the given files and the modules that import them, to the requested
   * depth. Returns absolute paths.
   */
  importersOf(files: Iterable<string>, options: ImportersOptions): Set<string>;
  /** Relative imports, workspace package imports and `#` imports that name no file. */
  unresolved: readonly UnresolvedImport[];
}

type Importers = Map<string, Set<string>>;

const MODULE_FILE = /\.[cm]?[jt]sx?$/;

function addImporter(importers: Importers, file: string, importer: string): void {
  let set = importers.get(file);
  if (set === undefined) {
    set = new Set();
    importers.set(file, set);
  }
  set.add(importer);
}

/** Matches URL schemes and absolute paths. */
const NOT_MODULE_RELATIVE = /^(?:[a-z][a-z\d+.-]*:|\/)/i;

function reach(
  importers: Importers,
  directoryImporters: Importers,
  files: Iterable<string>,
  depth: ImportDepth,
): Set<string> {
  const reached = new Set(files);
  const stack = [...reached];
  for (let file = stack.pop(); file !== undefined; file = stack.pop()) {
    const direct = [...(importers.get(file) ?? [])];
    for (const [directory, modules] of directoryImporters) {
      if (file.startsWith(directory)) {
        direct.push(...modules);
      }
    }
    for (const importer of direct) {
      if (!reached.has(importer)) {
        reached.add(importer);
        if (depth === 'transitive') {
          stack.push(importer);
        }
      }
    }
  }
  return reached;
}

/**
 * Builds the import graph reachable from `entries`. The graph follows static
 * imports, re-exports, and `import()` calls with literal specifiers. It omits
 * imports of packages outside the workspace.
 *
 * The graph also follows `new URL('<literal>', import.meta.url)`. A file path
 * adds an edge to that file. A directory path adds edges from every file
 * below it. The graph ignores directories that contain the module and paths
 * that do not exist.
 *
 * Literal `import.meta.resolve` specifiers add edges when they resolve to
 * workspace files. Unresolved specifiers do not add edges or appear in
 * `unresolved`.
 */
export function buildImportGraph({ workspace, entries }: ImportGraphOptions): ImportGraph {
  const resolve = createWorkspaceResolver(workspace);
  const valueImporters: Importers = new Map();
  const anyImporters: Importers = new Map();
  // Keyed by directory path with a trailing separator.
  const directoryImporters: Importers = new Map();
  const unresolved: UnresolvedImport[] = [];
  const queue = [...entries];
  const seen = new Set(queue);

  const link = (
    importer: string,
    specifier: string,
    importerMaps: Importers[],
    missing: 'report' | 'ignore' = 'report',
  ): void => {
    const resolution = resolve(specifier, importer);
    if ('external' in resolution) {
      return;
    }
    if ('unresolved' in resolution) {
      if (missing === 'report') {
        unresolved.push({ specifier, importer });
      }
      return;
    }
    for (const file of resolution.files) {
      for (const importers of importerMaps) {
        addImporter(importers, file, importer);
      }
      if (!seen.has(file)) {
        seen.add(file);
        queue.push(file);
      }
    }
  };

  const linkURL = (importer: string, url: string): void => {
    const request = url.replace(/[?#].*$/, '');
    if (request === '' || NOT_MODULE_RELATIVE.test(request)) {
      return;
    }
    const target = path.resolve(path.dirname(importer), request);
    const stats = statSync(target, { throwIfNoEntry: false });
    if (stats?.isDirectory() === true) {
      // A directory above the module, such as the package root, is a base
      // for other paths. Counting it would make the module import every file.
      if (!importer.startsWith(target + path.sep)) {
        addImporter(directoryImporters, target + path.sep, importer);
      }
    } else if (stats?.isFile() === true) {
      addImporter(valueImporters, target, importer);
      addImporter(anyImporters, target, importer);
      if (!seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  };

  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (!MODULE_FILE.test(file)) {
      continue;
    }
    const imports = readModuleImports(file, readFileSync(file, 'utf8'));
    for (const specifier of imports.value) {
      link(file, specifier, [valueImporters, anyImporters]);
    }
    for (const specifier of imports.typeOnly) {
      link(file, specifier, [anyImporters]);
    }
    for (const url of imports.urls) {
      linkURL(file, url);
    }
    for (const specifier of imports.resolved) {
      link(file, specifier, [valueImporters, anyImporters], 'ignore');
    }
  }
  return {
    importersOf: (files, { typeOnlyImports, depth }) =>
      reach(typeOnlyImports ? anyImporters : valueImporters, directoryImporters, files, depth),
    unresolved,
  };
}

import * as path from 'node:path';
import * as fs from 'node:fs';
import type { Rule } from 'eslint';

/**
 * Checks if a path is a relative import (starts with ./ or ../)
 */
function isRelativeImport(source: string): boolean {
  return source.startsWith('./') || source.startsWith('../');
}

/**
 * Checks if a path is a workspace "absolute" import for internal packages.
 */
function isNoemataImport(source: string): boolean {
  return source.startsWith('@noemata/');
}

/**
 * Extensions to try when resolving extensionless imports, in order of preference
 */
const RESOLVABLE_EXTENSIONS = ['.ts', '.d.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json'];

/**
 * Gets the extension from a file path
 */
function getExtension(file_path: string): string {
  return path.extname(file_path);
}

/**
 * Gets the "full" extension for import paths where `path.extname()` isn't sufficient.
 *
 * Example: `path.extname('foo.d.ts')` returns `.ts`, but for import repair we need `.d.ts`.
 */
function getImportExtension(import_path: string): string {
  if (import_path.endsWith('.d.ts')) return '.d.ts';
  return getExtension(import_path);
}

/**
 * Try to resolve an extensionless import by checking for files with common extensions
 */
function tryResolveExtension(base_path: string): string | null {
  for (const ext of RESOLVABLE_EXTENSIONS) {
    const full_path = base_path + ext;
    if (fs.existsSync(full_path)) {
      return ext;
    }
  }
  // Also try index files in directory
  if (fs.existsSync(base_path) && fs.statSync(base_path).isDirectory()) {
    for (const ext of RESOLVABLE_EXTENSIONS) {
      const index_path = path.join(base_path, `index${ext}`);
      if (fs.existsSync(index_path)) {
        return `/index${ext}`;
      }
    }
  }
  return null;
}

type PackageExportsMap = Record<string, string>;

function safeReadJsonFile(file_path: string): unknown | null {
  try {
    const raw = fs.readFileSync(file_path, 'utf8');
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function findWorkspaceRootFromPath(file_path: string): string | null {
  // Walk upwards until we find a monorepo marker.
  let dir = path.dirname(file_path);
  while (true) {
    if (
      fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')) ||
      fs.existsSync(path.join(dir, 'pnpm-workspace.yml'))
    ) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function getWorkspaceRoot(context: Rule.RuleContext, current_file: string): string {
  // In editors, ESLint may run with cwd set to a package directory (e.g. apps/noemata-app),
  // which would break our @noemata/* resolution. Prefer discovering the monorepo root from
  // the current file's path.
  return findWorkspaceRootFromPath(current_file) ?? context.cwd ?? process.cwd();
}

function getPackageExports(package_dir: string): PackageExportsMap | null {
  const pkg_json_path = path.join(package_dir, 'package.json');
  const data = safeReadJsonFile(pkg_json_path);
  if (!data || typeof data !== 'object') return null;

  const exports_field = (data as any).exports as unknown;
  if (!exports_field || typeof exports_field !== 'object' || Array.isArray(exports_field))
    return null;

  // We only support simple string mappings (the pattern used in this repo).
  const out: PackageExportsMap = {};
  for (const [k, v] of Object.entries(exports_field as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchWildcard(pattern: string, value: string): string[] | null {
  if (!pattern.includes('*')) return null;
  const parts = pattern.split('*');
  const regex = new RegExp(`^${parts.map(escapeRegExp).join('(.*?)')}$`);
  const match = value.match(regex);
  if (!match) return null;
  return match.slice(1);
}

function applyWildcardTemplate(template: string, captures: string[]): string {
  let idx = 0;
  return template.replace(/\*/g, () => captures[idx++] ?? '');
}

function resolveViaPackageExports(
  package_dir: string,
  exports_map: PackageExportsMap,
  subpath: string,
): string | null {
  // subpath is like "model/auth/auth.js" (no leading slash)
  // Export keys are like "./model/*" -> "./src/shared/model/*"
  // or "./config/*" -> "./src/shared/config/*"
  const candidates = Object.entries(exports_map);

  // Prefer longer/more-specific matches.
  candidates.sort((a, b) => b[0].length - a[0].length);

  for (const [key, target] of candidates) {
    if (!key.startsWith('./')) continue;
    const key_no_dot = key.slice(2); // "model/*"

    // Handle catch-all wildcard exports like "./*" -> "./src/shared/*"
    if (key_no_dot === '*') {
      const mapped = target.replace('*', subpath);
      const mapped_no_dot = mapped.startsWith('./') ? mapped.slice(2) : mapped;
      return path.join(package_dir, mapped_no_dot);
    }

    // Handle wildcard exports with suffix/prefix, e.g. "./server/*.ts" -> "./src/server/*.ts"
    // or "./*.ts" -> "./src/shared/*.ts".
    const wildcard_captures = matchWildcard(key_no_dot, subpath);
    if (wildcard_captures) {
      const mapped = applyWildcardTemplate(target, wildcard_captures);
      const mapped_no_dot = mapped.startsWith('./') ? mapped.slice(2) : mapped;
      return path.join(package_dir, mapped_no_dot);
    }

    if (key_no_dot.endsWith('/*')) {
      const prefix = key_no_dot.slice(0, -1); // keep trailing "/" (e.g. "model/")
      if (!subpath.startsWith(prefix)) continue;
      const rest = subpath.slice(prefix.length); // part that matches "*"
      const mapped = target.replace('*', rest);
      const mapped_no_dot = mapped.startsWith('./') ? mapped.slice(2) : mapped;
      return path.join(package_dir, mapped_no_dot);
    }

    if (subpath === key_no_dot) {
      const mapped_no_dot = target.startsWith('./') ? target.slice(2) : target;
      return path.join(package_dir, mapped_no_dot);
    }
  }

  return null;
}

const workspace_package_dirs = new Map<string, Map<string, string>>();

/**
 * Directory of the workspace package named `package_name`, from the `packages:`
 * globs in `pnpm-workspace.yaml`. Package directory names may differ from
 * package names (`packages/integration-docker` holds
 * `@noemata/integration-docker`). Cached per workspace root.
 */
function findWorkspacePackageDir(workspace_root: string, package_name: string): string | null {
  let dirs = workspace_package_dirs.get(workspace_root);
  if (!dirs) {
    dirs = new Map();
    const manifest = path.join(workspace_root, 'pnpm-workspace.yaml');
    const globs = fs.existsSync(manifest)
      ? fs
          .readFileSync(manifest, 'utf8')
          .split('\n')
          .map((line) => /^\s+-\s+['"]?([^'"\s]+)['"]?\s*$/.exec(line)?.[1])
          .filter((glob): glob is string => glob !== undefined && glob.endsWith('/*'))
      : ['packages/*', 'apps/*'];
    for (const glob of globs) {
      const parent = path.join(workspace_root, glob.slice(0, -2));
      if (!fs.existsSync(parent)) continue;
      for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const data = safeReadJsonFile(path.join(parent, entry.name, 'package.json'));
        const name =
          data && typeof data === 'object' ? (data as { name?: unknown }).name : undefined;
        if (typeof name === 'string') dirs.set(name, path.join(parent, entry.name));
      }
    }
    workspace_package_dirs.set(workspace_root, dirs);
  }
  return dirs.get(package_name) ?? null;
}

function resolveNoemataImportToPath(
  import_path: string,
  workspace_root: string,
  exports_cache: Map<string, PackageExportsMap | null>,
): string | null {
  // Format: @noemata/<pkg>/<subpath...>
  const after_scope = import_path.slice('@noemata/'.length);
  const first_slash = after_scope.indexOf('/');
  if (first_slash === -1) {
    // Bare package import (e.g. "@noemata/std") - skip resolving to a file.
    return null;
  }

  const package_name = after_scope.slice(0, first_slash);
  const subpath = after_scope.slice(first_slash + 1);

  const package_dir = findWorkspacePackageDir(workspace_root, `@noemata/${package_name}`);
  if (!package_dir) return null;

  let exports_map = exports_cache.get(package_dir);
  if (exports_map === undefined) {
    exports_map = getPackageExports(package_dir);
    exports_cache.set(package_dir, exports_map);
  }
  if (!exports_map) return null;

  return resolveViaPackageExports(package_dir, exports_map, subpath);
}

function isBareNoemataPackageImport(import_path: string): boolean {
  if (!isNoemataImport(import_path)) return false;
  const after_scope = import_path.slice('@noemata/'.length);
  return !after_scope.includes('/');
}

/** Checks relative and workspace imports for missing or incorrect file paths and extensions. */
export const importExtensionRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Check relative and workspace imports against files on disk',
    },
    fixable: 'code',
    schema: [],
    messages: {
      file_not_found: 'Import "{{source}}" references a file that does not exist.',
      missing_extension: 'Import "{{source}}" is missing an extension. Use "{{resolved}}" instead.',
      incorrect_extension:
        'Import "{{source}}" references a file that does not exist. Use "{{resolved}}" instead.',
    },
  },
  create(context) {
    const current_file = context.filename;
    const current_dir = path.dirname(current_file);
    const workspace_root = getWorkspaceRoot(context, current_file);
    const noemata_exports_cache = new Map<string, PackageExportsMap | null>();

    // Skip if we can't determine a real file path (e.g., in some test scenarios)
    if (!current_file || !path.isAbsolute(current_file)) {
      return {};
    }

    function resolveImportToPath(import_path: string): string | null {
      if (isRelativeImport(import_path)) {
        return path.resolve(current_dir, import_path);
      }
      if (isNoemataImport(import_path)) {
        return resolveNoemataImportToPath(import_path, workspace_root, noemata_exports_cache);
      }
      return null;
    }

    function fileExistsAsFile(file_path: string): boolean {
      return fs.existsSync(file_path) && fs.statSync(file_path).isFile();
    }

    function checkImportSource(node: Rule.Node) {
      const source = (node as any).source as
        { value: unknown; raw?: string; range?: [number, number] } | null | undefined;
      if (!source || typeof source.value !== 'string') return;

      const import_path = source.value;
      // Bundler query imports resolve through plugins; filesystem autofixes would remove their semantics.
      if (import_path.includes('?')) {
        return;
      }

      // Only check relative imports and @noemata/* workspace imports.
      if (!isRelativeImport(import_path) && !isNoemataImport(import_path)) return;

      const ext = getImportExtension(import_path);

      // @noemata imports must be resolved via package.json exports (which may require certain
      // extensions in the export keys, e.g. "./server/*.ts").
      if (isNoemataImport(import_path)) {
        if (isBareNoemataPackageImport(import_path)) return;

        const resolved_path = resolveImportToPath(import_path);
        if (resolved_path && fileExistsAsFile(resolved_path)) {
          return;
        }

        const base_import_path = ext ? import_path.slice(0, -ext.length) : import_path;
        for (const candidate_ext of RESOLVABLE_EXTENSIONS) {
          const candidate_import_path = base_import_path + candidate_ext;
          const resolved_candidate_path = resolveImportToPath(candidate_import_path);
          if (resolved_candidate_path && fileExistsAsFile(resolved_candidate_path)) {
            const messageId = ext ? 'incorrect_extension' : 'missing_extension';
            context.report({
              node,
              messageId,
              data: {
                source: import_path,
                resolved: candidate_import_path,
              },
              fix(fixer) {
                const quote = source.raw?.startsWith("'") ? "'" : '"';
                return fixer.replaceTextRange(
                  source.range!,
                  `${quote}${candidate_import_path}${quote}`,
                );
              },
            });
            return;
          }
        }

        context.report({
          node,
          messageId: 'file_not_found',
          data: {
            source: import_path,
          },
        });
        return;
      }

      // Resolve the full path (relative imports)
      const resolved_path = resolveImportToPath(import_path);
      if (!resolved_path) return;

      // Check if the file exists as-is
      if (fileExistsAsFile(resolved_path)) {
        return; // File exists, all good
      }

      if (ext) {
        // Import has an explicit extension, but the file doesn't exist. Try to resolve to a
        // different extension (e.g. imported as .js but file exists as .ts).
        const import_path_without_ext = import_path.slice(0, -ext.length);
        const resolved_path_without_ext = resolveImportToPath(import_path_without_ext);
        if (!resolved_path_without_ext) return;
        const resolved_ext = tryResolveExtension(resolved_path_without_ext);

        if (resolved_ext) {
          const fixed_path = import_path_without_ext + resolved_ext;
          context.report({
            node,
            messageId: 'incorrect_extension',
            data: {
              source: import_path,
              resolved: fixed_path,
            },
            fix(fixer) {
              const quote = source.raw?.startsWith("'") ? "'" : '"';
              return fixer.replaceTextRange(source.range!, `${quote}${fixed_path}${quote}`);
            },
          });
          return;
        }
      } else {
        // Import is extensionless - try to resolve the correct extension.
        // Try to resolve the correct extension
        const resolved_ext = tryResolveExtension(resolved_path);
        if (resolved_ext) {
          const fixed_path = import_path + resolved_ext;
          context.report({
            node,
            messageId: 'missing_extension',
            data: {
              source: import_path,
              resolved: fixed_path,
            },
            fix(fixer) {
              const quote = source.raw?.startsWith("'") ? "'" : '"';
              return fixer.replaceTextRange(source.range!, `${quote}${fixed_path}${quote}`);
            },
          });
          return;
        }
      }

      // File doesn't exist and we couldn't resolve it
      context.report({
        node,
        messageId: 'file_not_found',
        data: {
          source: import_path,
        },
      });
    }

    return {
      ImportDeclaration: checkImportSource,
      ExportNamedDeclaration: checkImportSource,
      ExportAllDeclaration: checkImportSource,
    };
  },
};

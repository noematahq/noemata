import * as path from 'node:path';
import * as fs from 'node:fs';
import type { Rule } from 'eslint';

const RESOLVABLE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json'];

type PackageInfo = {
  root: string;
  name: string | null;
  export_map: Map<string, string>;
  wildcard_exports: Array<{ export_key: string; target_pattern: string }>;
};

const package_cache = new Map<string, PackageInfo | null>();

function isRelativeImport(source: string): boolean {
  return source.startsWith('./') || source.startsWith('../');
}

function normalizePath(file_path: string): string {
  return path.normalize(file_path);
}

function resolveIndexFile(dir_path: string): string | null {
  for (const ext of RESOLVABLE_EXTENSIONS) {
    const index_path = path.join(dir_path, `index${ext}`);
    if (fs.existsSync(index_path) && fs.statSync(index_path).isFile()) {
      return index_path;
    }
  }
  return null;
}

function resolveFilePath(base_path: string): string | null {
  if (fs.existsSync(base_path)) {
    const stat = fs.statSync(base_path);
    if (stat.isFile()) return base_path;
    if (stat.isDirectory()) return resolveIndexFile(base_path);
  }

  if (path.extname(base_path)) {
    return null;
  }

  for (const ext of RESOLVABLE_EXTENSIONS) {
    const candidate = `${base_path}${ext}`;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  return null;
}

function resolveImportTarget(current_dir: string, import_path: string): string | null {
  const resolved_path = path.resolve(current_dir, import_path);
  const ext = path.extname(import_path);

  if (ext) {
    if (fs.existsSync(resolved_path) && fs.statSync(resolved_path).isFile()) {
      return resolved_path;
    }
    if (fs.existsSync(resolved_path) && fs.statSync(resolved_path).isDirectory()) {
      return resolveIndexFile(resolved_path);
    }
    return null;
  }

  return resolveFilePath(resolved_path);
}

function isWorkspacePackageRoot(repo_root: string, package_root: string): boolean {
  const parent_dir = path.basename(path.dirname(package_root));
  if (parent_dir === 'packages' || parent_dir === 'apps') {
    return true;
  }

  const relative = path.relative(repo_root, package_root);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false;
  const [workspace_folder, package_name] = relative.split(path.sep);
  return Boolean(package_name && (workspace_folder === 'packages' || workspace_folder === 'apps'));
}

function isWorkspaceRoot(root_path: string): boolean {
  const pnpm_workspace = path.join(root_path, 'pnpm-workspace.yaml');
  if (fs.existsSync(pnpm_workspace)) return true;

  const package_json_path = path.join(root_path, 'package.json');
  if (!fs.existsSync(package_json_path)) return false;

  try {
    const package_json = JSON.parse(fs.readFileSync(package_json_path, 'utf8')) as {
      workspaces?: unknown;
    };
    return Boolean(package_json.workspaces);
  } catch {
    return false;
  }
}

function findWorkspaceRoot(start_paths: string[]): string | null {
  for (const start_path of start_paths) {
    if (!start_path) continue;
    let current_dir = start_path;
    if (!fs.existsSync(current_dir)) {
      current_dir = path.dirname(current_dir);
    } else if (fs.statSync(current_dir).isFile()) {
      current_dir = path.dirname(current_dir);
    }

    while (true) {
      if (isWorkspaceRoot(current_dir)) {
        return current_dir;
      }

      const parent = path.dirname(current_dir);
      if (parent === current_dir) break;
      current_dir = parent;
    }
  }

  return null;
}

function findPackageRoot(start_path: string, repo_root: string): string | null {
  let current_dir = start_path;
  const repo_root_is_ancestor =
    repo_root && path.resolve(start_path).startsWith(path.resolve(repo_root));
  if (!fs.existsSync(current_dir)) {
    current_dir = path.dirname(current_dir);
  } else if (fs.statSync(current_dir).isFile()) {
    current_dir = path.dirname(current_dir);
  }

  while (true) {
    const package_json = path.join(current_dir, 'package.json');
    if (fs.existsSync(package_json)) {
      if (isWorkspacePackageRoot(repo_root, current_dir)) {
        return current_dir;
      }
      if (!current_dir.includes(`${path.sep}node_modules${path.sep}`)) {
        return current_dir;
      }
    }

    const parent = path.dirname(current_dir);
    if (parent === current_dir) return null;
    if (repo_root_is_ancestor && repo_root && !parent.startsWith(repo_root)) return null;
    current_dir = parent;
  }
}

function collectExportTargets(exports_value: unknown): string[] {
  if (!exports_value) return [];
  if (typeof exports_value === 'string') return [exports_value];
  if (typeof exports_value !== 'object') return [];

  const targets: string[] = [];
  for (const value of Object.values(exports_value as Record<string, unknown>)) {
    targets.push(...collectExportTargets(value));
  }
  return targets;
}

function buildExportMap(
  package_root: string,
  exports_field: unknown,
): {
  export_map: Map<string, string>;
  wildcard_exports: Array<{ export_key: string; target_pattern: string }>;
} {
  const export_map = new Map<string, string>();
  const wildcard_exports: Array<{ export_key: string; target_pattern: string }> = [];
  if (!exports_field || typeof exports_field !== 'object') {
    return { export_map, wildcard_exports };
  }

  for (const [export_key, export_value] of Object.entries(
    exports_field as Record<string, unknown>,
  )) {
    const targets = collectExportTargets(export_value);
    for (const target of targets) {
      if (typeof target !== 'string') continue;
      if (export_key.includes('*') || target.includes('*')) {
        wildcard_exports.push({
          export_key,
          target_pattern: path.resolve(package_root, target),
        });
        continue;
      }

      const absolute_target = path.resolve(package_root, target);
      const resolved_target = resolveFilePath(absolute_target);
      if (!resolved_target) continue;

      const normalized_target = normalizePath(resolved_target);
      if (!export_map.has(normalized_target)) {
        export_map.set(normalized_target, export_key);
      }
    }
  }

  return { export_map, wildcard_exports };
}

function getPackageInfo(package_root: string): PackageInfo | null {
  if (package_cache.has(package_root)) {
    return package_cache.get(package_root) ?? null;
  }

  const package_json_path = path.join(package_root, 'package.json');
  if (!fs.existsSync(package_json_path)) {
    package_cache.set(package_root, null);
    return null;
  }

  try {
    const package_json = JSON.parse(fs.readFileSync(package_json_path, 'utf8')) as {
      name?: string;
      exports?: unknown;
    };

    const { export_map, wildcard_exports } = buildExportMap(package_root, package_json.exports);
    const info: PackageInfo = {
      root: package_root,
      name: package_json.name ?? null,
      export_map,
      wildcard_exports,
    };

    package_cache.set(package_root, info);
    return info;
  } catch {
    package_cache.set(package_root, null);
    return null;
  }
}

function toPackageImport(package_name: string, export_key: string): string {
  if (export_key === '.') return package_name;
  if (export_key.startsWith('./')) return `${package_name}/${export_key.slice(2)}`;
  return `${package_name}/${export_key}`;
}

function normalizeToPosix(file_path: string): string {
  return file_path.split(path.sep).join('/');
}

function applyWildcard(template: string, parts: string[]): string {
  let result = template;
  for (const part of parts) {
    const index = result.indexOf('*');
    if (index === -1) break;
    result = `${result.slice(0, index)}${part}${result.slice(index + 1)}`;
  }
  return result;
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchWildcardExport(
  resolved_import: string,
  package_root: string,
  wildcard_exports: Array<{ export_key: string; target_pattern: string }>,
): string | null {
  const resolved_relative = normalizeToPosix(path.relative(package_root, resolved_import));
  if (!resolved_relative || resolved_relative.startsWith('..')) {
    return null;
  }

  for (const wildcard of wildcard_exports) {
    const target_relative = normalizeToPosix(path.relative(package_root, wildcard.target_pattern));
    if (!target_relative || target_relative.startsWith('..')) {
      continue;
    }

    const pattern_source = escapeRegexLiteral(target_relative).replace(/\\\*/g, '(.+)');
    const regex = new RegExp(`^${pattern_source}$`);
    const match = resolved_relative.match(regex);
    if (!match) continue;

    const parts = match.slice(1);
    if ((wildcard.export_key === './*' || wildcard.export_key === '*') && parts.length === 1) {
      const leaf = parts[0].split('/').pop() ?? parts[0];
      if (leaf === 'index' || /^index\.[^/]+$/.test(leaf)) {
        return '.';
      }
    }
    return applyWildcard(wildcard.export_key, parts);
  }

  return null;
}

export const noRelativeCrossPackageImportsRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Forbid relative imports that cross package boundaries',
    },
    fixable: 'code',
    schema: [],
    messages: {
      relative_cross_package_import:
        'Relative import "{{source}}" crosses package boundary. Use "{{packageImport}}" instead.',
      relative_cross_package_import_unfixable:
        'Relative import "{{source}}" crosses package boundary. Use the package entrypoint for "{{packageName}}".',
    },
  },
  create(context) {
    const raw_filename = context.filename;
    const cwd = context.cwd;
    if (!raw_filename || raw_filename === '<input>') {
      return {};
    }

    const current_file = path.isAbsolute(raw_filename)
      ? raw_filename
      : path.resolve(cwd, raw_filename);
    const repo_root = findWorkspaceRoot([current_file, cwd]) ?? cwd;

    if (!path.isAbsolute(current_file)) {
      return {};
    }

    const current_dir = path.dirname(current_file);
    const current_package_root = findPackageRoot(current_file, repo_root);

    if (!current_package_root) {
      return {};
    }

    function checkImportSource(node: Rule.Node) {
      const source = (node as any).source as
        { value: unknown; raw?: string; range?: [number, number] } | null | undefined;
      if (!source || typeof source.value !== 'string') return;

      const import_path = source.value;
      if (!isRelativeImport(import_path)) return;

      const resolved_import = resolveImportTarget(current_dir, import_path);
      const resolved_path = resolved_import ?? path.resolve(current_dir, import_path);
      const target_package_root = findPackageRoot(resolved_path, repo_root);

      if (!target_package_root || target_package_root === current_package_root) {
        return;
      }

      const target_package = getPackageInfo(target_package_root);
      const package_name = target_package?.name ?? 'the target package';
      const export_key = target_package
        ? (() => {
            const resolved_for_export = normalizePath(resolved_import ?? resolved_path);
            return (
              target_package.export_map.get(resolved_for_export) ??
              matchWildcardExport(
                resolved_for_export,
                target_package.root,
                target_package.wildcard_exports,
              )
            );
          })()
        : null;

      if (export_key && target_package?.name) {
        const package_import = toPackageImport(target_package.name, export_key);
        context.report({
          node,
          messageId: 'relative_cross_package_import',
          data: {
            source: import_path,
            packageImport: package_import,
          },
          fix(fixer) {
            const quote = source.raw?.startsWith("'") ? "'" : '"';
            return fixer.replaceTextRange(source.range!, `${quote}${package_import}${quote}`);
          },
        });
        return;
      }

      context.report({
        node,
        messageId: 'relative_cross_package_import_unfixable',
        data: {
          source: import_path,
          packageName: package_name,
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

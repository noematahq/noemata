import { InvalidIntegrationManifestError } from './manifest_errors.ts';

export const INTEGRATION_CATEGORIES = [
  'coding',
  'databases',
  'host',
  'containers',
  'opentelemetry',
  'noemata',
] as const;

export type IntegrationCategory = (typeof INTEGRATION_CATEGORIES)[number];

export const SIGNALS = ['metrics', 'logs', 'traces'] as const;

export type Signal = (typeof SIGNALS)[number];

/**
 * A Lucide or OpenTelemetry language icon name, or SVG files given by paths
 * relative to the frame pack: one file, or one per color mode. Has the shape
 * of `IconSource` in `@noemata/frames-store`, which this published package
 * does not depend on.
 */
export type IntegrationIcon = string | { file: string | { light: string; dark: string } };

/** What a package's `noemata` field says about one integration, with paths left as written. */
export interface IntegrationManifest {
  /** The integration's display title, e.g. `Claude Code`. */
  name: string;
  /** The icon shown beside {@link name}, or `null` when the manifest declares none. */
  icon: IntegrationIcon | null;
  description: string;
  category: IntegrationCategory;
  signals: Signal[];
  /** Ids of integrations that must be installed alongside this one. */
  requires: string[];
  /** Package-relative path of the frame pack directory. `null` when the integration ships none. */
  frames: string | null;
  /** Package-relative path of the skill pack directory. `null` when the integration ships none. */
  skills: string | null;
  /** Package-relative path of the settings JSON Schema. `null` when the integration accepts no settings. */
  settings: string | null;
  /**
   * Top-level settings keys that each deployment revision records in
   * `.settings.json` under `integrations.<id>`, where `@expr/from_settings`
   * reads them. Empty when the manifest lists no keys.
   */
  revision_settings: string[];
  /** Enabled in every project that loads the package. */
  required: boolean;
  /** Not offered by the wizard; enabled by id or through another integration's `requires`. */
  hidden: boolean;
}

/** One integration a package provides. */
export interface PackagedIntegration {
  /** The `id` of a single-integration package's manifest, or the key under `noemata.integrations`. */
  id: string;
  /** Package-relative path of the entry module. `null` when the integration has none. */
  entry: string | null;
  manifest: IntegrationManifest;
}

/** An integration package as read from its `package.json`. */
export interface IntegrationPackage {
  packageName: string;
  version: string;
  /** Semver range of Noemata versions the package supports. */
  compatibility: string;
  /** In manifest order; one entry for a single-integration package. */
  integrations: PackagedIntegration[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Typed readers over one manifest object; `prefix` names it in error messages. */
class ManifestFields {
  private readonly packageName: string;
  private readonly record: Record<string, unknown>;
  private readonly prefix: string;

  constructor(packageName: string, record: Record<string, unknown>, prefix: string) {
    this.packageName = packageName;
    this.record = record;
    this.prefix = prefix;
  }

  fail(key: string, expectation: string): never {
    throw new InvalidIntegrationManifestError(
      this.packageName,
      `"${this.prefix}${key}" must be ${expectation}`,
    );
  }

  string(key: string): string {
    const value = this.record[key];
    if (typeof value !== 'string' || value === '') {
      this.fail(key, 'a non-empty string');
    }
    return value;
  }

  optionalIcon(key: string): IntegrationIcon | null {
    const value = this.record[key];
    if (value === undefined) {
      return null;
    }
    if (typeof value === 'string' && value !== '') {
      return value;
    }
    const file = isRecord(value) ? value.file : undefined;
    if (isPackFilePath(file)) {
      return { file };
    }
    if (isRecord(file) && isPackFilePath(file.light) && isPackFilePath(file.dark)) {
      return { file: { light: file.light, dark: file.dark } };
    }
    this.fail(
      key,
      'an icon name or { "file": <SVG path in the frame pack, or { "light", "dark" } paths> }',
    );
  }

  optionalPath(key: string): string | null {
    const value = this.record[key];
    if (value === undefined) {
      return null;
    }
    if (typeof value !== 'string' || value === '') {
      this.fail(key, 'a package-relative path');
    }
    return value;
  }

  stringList(key: string): string[] {
    const value = this.record[key];
    if (value === undefined) {
      return [];
    }
    if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
      this.fail(key, 'a list of strings');
    }
    return value;
  }

  flag(key: string): boolean {
    const value = this.record[key];
    if (value === undefined) {
      return false;
    }
    if (typeof value !== 'boolean') {
      this.fail(key, 'a boolean');
    }
    return value;
  }

  oneOf<T extends string>(key: string, allowed: readonly T[]): T {
    return this.member(key, this.record[key], allowed);
  }

  signals(key: string): Signal[] {
    const value = this.record[key];
    if (!Array.isArray(value)) {
      this.fail(key, 'a list');
    }
    return value.map((signal) => this.member(key, signal, SIGNALS));
  }

  private member<T extends string>(key: string, value: unknown, allowed: readonly T[]): T {
    const match = allowed.find((candidate) => candidate === value);
    if (match === undefined) {
      this.fail(key, `one of ${allowed.join(', ')}`);
    }
    return match;
  }
}

/**
 * An integration id: one path segment of lowercase letters, digits, `_` and
 * `-`, since ids name pack directories and settings keys.
 */
const INTEGRATION_ID = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;

/** The export conditions tried, in order, when `exports` maps a subpath to a conditions object. */
const ENTRY_CONDITIONS = ['import', 'node', 'default', 'require'] as const;

/**
 * The target a conditions object resolves to: a string as is, otherwise the
 * first of {@link ENTRY_CONDITIONS} that is present, resolved the same way so
 * nested conditions (`{ import: { types, default } }`) reach their file.
 */
function resolveConditions(target: unknown): string | null {
  if (typeof target === 'string') {
    return target;
  }
  if (!isRecord(target)) {
    return null;
  }
  for (const condition of ENTRY_CONDITIONS) {
    if (condition in target) {
      const resolved = resolveConditions(target[condition]);
      if (resolved !== null) {
        return resolved;
      }
    }
  }
  return null;
}

/**
 * Package-relative file that `subpath` (`.` or `./name`) resolves to through
 * `exports`: a string or a conditions object, nested or flat, either as the
 * whole field for `.` or under the subpath's key. `.` falls back to `main`.
 * `null` when the package exports nothing at that subpath.
 */
export function resolvePackageEntry(
  packageJson: Record<string, unknown>,
  subpath = '.',
): string | null {
  const exports = packageJson.exports;
  if (typeof exports === 'string') {
    return subpath === '.' ? exports : null;
  }
  if (isRecord(exports)) {
    if (Object.keys(exports).some((key) => key.startsWith('.'))) {
      const target = exports[subpath];
      return target === undefined ? null : resolveConditions(target);
    }
    return subpath === '.' ? resolveConditions(exports) : null;
  }
  return subpath === '.' && typeof packageJson.main === 'string' ? packageJson.main : null;
}

/** Returns whether `path` is a relative `.svg` path inside the frame pack. */
function isPackFilePath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.endsWith('.svg') &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
  );
}

function parseManifest(fields: ManifestFields): IntegrationManifest {
  const manifest = {
    name: fields.string('name'),
    icon: fields.optionalIcon('icon'),
    description: fields.string('description'),
    category: fields.oneOf('category', INTEGRATION_CATEGORIES),
    signals: fields.signals('signals'),
    requires: fields.stringList('requires'),
    frames: fields.optionalPath('frames'),
    skills: fields.optionalPath('skills'),
    settings: fields.optionalPath('settings'),
    revision_settings: fields.stringList('revision_settings'),
    required: fields.flag('required'),
    hidden: fields.flag('hidden'),
  };
  if (manifest.icon !== null && typeof manifest.icon !== 'string' && manifest.frames === null) {
    fields.fail('icon', 'an icon name when the integration ships no frame pack');
  }
  return manifest;
}

/**
 * Validate a parsed `package.json` as an integration package. Throws
 * {@link InvalidIntegrationManifestError} naming the offending field.
 *
 * The `noemata` field describes one integration with an `id` and the package's
 * `.` export as its entry module, or several integrations under `integrations`.
 * Each multi-integration entry is keyed by id and names its entry module as an
 * export subpath. `compatibility` applies to the whole package.
 */
export function parseIntegrationPackage(packageJson: unknown): IntegrationPackage {
  if (!isRecord(packageJson)) {
    throw new InvalidIntegrationManifestError('<unknown>', 'package.json is not an object');
  }
  const packageName = packageJson.name;
  if (typeof packageName !== 'string' || packageName === '') {
    throw new InvalidIntegrationManifestError('<unnamed>', '"name" must be a non-empty string');
  }
  if (typeof packageJson.version !== 'string') {
    throw new InvalidIntegrationManifestError(packageName, '"version" must be a string');
  }
  const manifest = packageJson.noemata;
  if (!isRecord(manifest)) {
    throw new InvalidIntegrationManifestError(packageName, '"noemata" field is missing');
  }
  const top = new ManifestFields(packageName, manifest, '');
  const compatibility = top.string('compatibility');

  if (manifest.integrations === undefined) {
    const id = top.string('id');
    if (!INTEGRATION_ID.test(id)) {
      throw new InvalidIntegrationManifestError(
        packageName,
        `"id" "${id}" is not an id: use lowercase letters, digits, "_" and "-"`,
      );
    }
    return {
      packageName,
      version: packageJson.version,
      compatibility,
      integrations: [
        {
          id,
          entry: resolvePackageEntry(packageJson),
          manifest: parseManifest(top),
        },
      ],
    };
  }

  const entries = manifest.integrations;
  if (!isRecord(entries) || Object.keys(entries).length === 0) {
    throw new InvalidIntegrationManifestError(
      packageName,
      '"integrations" must be an object with one entry per integration id',
    );
  }
  const integrations = Object.entries(entries).map(([id, value]) => {
    const prefix = `integrations.${id}.`;
    if (!INTEGRATION_ID.test(id)) {
      throw new InvalidIntegrationManifestError(
        packageName,
        `"integrations" key "${id}" is not an id: use lowercase letters, digits, "_" and "-"`,
      );
    }
    if (!isRecord(value)) {
      throw new InvalidIntegrationManifestError(
        packageName,
        `"integrations.${id}" must be an object`,
      );
    }
    const fields = new ManifestFields(packageName, value, prefix);
    const subpath = fields.optionalPath('entry');
    let entry: string | null = null;
    if (subpath !== null) {
      entry = resolvePackageEntry(packageJson, subpath);
      if (entry === null) {
        throw new InvalidIntegrationManifestError(
          packageName,
          `"${prefix}entry" names ${subpath}, which "exports" does not provide`,
        );
      }
    }
    return { id, entry, manifest: parseManifest(fields) };
  });
  return { packageName, version: packageJson.version, compatibility, integrations };
}

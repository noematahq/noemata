/**
 * Reports on how stale our pinned package versions are.
 *
 * Every real dependency in this repo is pinned once, in the pnpm `catalog:`
 * (see pnpm-workspace.yaml and the root AGENTS.md), so there should be no
 * version drift by construction. This script still scans every workspace
 * `package.json` for literal (non-`catalog:`, non-`workspace:`) pins and
 * flags any that disagree with each other or with the catalog, in case that
 * invariant is ever bypassed. For every pinned package it then asks the npm
 * registry how old the pin is and how many releases (and majors/minors) we
 * are behind latest, and prints a report sorted with the most stale
 * packages first.
 *
 * Usage:
 *   node ./scripts/package_version_audit.ts [top]
 *
 *   top - optional: only print the N most stale rows in the main table
 *         (default: all)
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import yaml from 'yaml';

const rootDir = path.resolve(import.meta.dirname, '../../..');
const REGISTRY_URL = 'https://registry.npmjs.org';
const CONCURRENCY = 12;
const REQUEST_TIMEOUT_MS = 20_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEP_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

export interface ParsedVersion {
  raw: string;
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

export function parseVersion(input: string): ParsedVersion | null {
  const cleaned = input.trim().replace(/^[\^~]/, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(cleaned);
  if (!match) {
    return null;
  }
  return {
    raw: cleaned,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

export function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) {
    return a.major - b.major;
  }
  if (a.minor !== b.minor) {
    return a.minor - b.minor;
  }
  if (a.patch !== b.patch) {
    return a.patch - b.patch;
  }
  if (a.prerelease && !b.prerelease) {
    return -1;
  }
  if (!a.prerelease && b.prerelease) {
    return 1;
  }
  if (a.prerelease && b.prerelease) {
    return a.prerelease.localeCompare(b.prerelease);
  }
  return 0;
}

function readCatalog(): Record<string, string> {
  const doc = yaml.parse(readFileSync(path.join(rootDir, 'pnpm-workspace.yaml'), 'utf8')) as {
    catalog?: Record<string, string>;
  };
  return doc.catalog ?? {};
}

function findWorkspacePackageJsonFiles(): string[] {
  const files = [path.join(rootDir, 'package.json')];
  for (const group of ['packages', 'apps']) {
    const groupDir = path.join(rootDir, group);
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const pkgJsonPath = path.join(groupDir, entry.name, 'package.json');
      if (existsSync(pkgJsonPath)) {
        files.push(pkgJsonPath);
      }
    }
  }
  return files;
}

export interface DeclaredVersion {
  source: string;
  version: string;
}

/** Package name -> every literal (non-catalog, non-workspace) version pin found, with where it came from. */
function collectLiteralVersions(files: string[]): Map<string, DeclaredVersion[]> {
  const declared = new Map<string, DeclaredVersion[]>();
  for (const file of files) {
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >;
    for (const field of DEP_FIELDS) {
      for (const [name, version] of Object.entries(pkg[field] ?? {})) {
        if (version === 'catalog:' || version.startsWith('workspace:')) {
          continue;
        }
        const list = declared.get(name) ?? [];
        list.push({ source: `${path.relative(rootDir, file)} (${field})`, version });
        declared.set(name, list);
      }
    }
  }
  return declared;
}

export interface DriftIssue {
  name: string;
  pins: { version: string; sources: string[] }[];
}

/** Flags packages pinned to more than one distinct version across the catalog + literal pins. */
export function detectDrift(
  catalog: Record<string, string>,
  declared: Map<string, DeclaredVersion[]>,
): DriftIssue[] {
  const issues: DriftIssue[] = [];
  for (const [name, entries] of declared) {
    const bySource = new Map<string, string[]>();
    for (const entry of entries) {
      const sources = bySource.get(entry.version) ?? [];
      sources.push(entry.source);
      bySource.set(entry.version, sources);
    }
    const catalogVersion = catalog[name];
    if (catalogVersion) {
      const sources = bySource.get(catalogVersion) ?? [];
      sources.push('pnpm-workspace.yaml (catalog)');
      bySource.set(catalogVersion, sources);
    }
    if (bySource.size > 1) {
      issues.push({
        name,
        pins: [...bySource.entries()].map(([version, sources]) => ({ version, sources })),
      });
    }
  }
  return issues.sort((a, b) => a.name.localeCompare(b.name));
}

/** The version we treat as "ours" for a package: the catalog pin, or the most common literal pin. */
export function resolvePinnedVersion(
  name: string,
  catalog: Record<string, string>,
  declared: Map<string, DeclaredVersion[]>,
): string | null {
  if (catalog[name]) {
    return catalog[name];
  }
  const entries = declared.get(name);
  if (!entries || entries.length === 0) {
    return null;
  }
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.version, (counts.get(entry.version) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

interface RegistryMeta {
  latest: string;
  time: Record<string, string>;
}

async function fetchRegistryMeta(name: string, signal: AbortSignal): Promise<RegistryMeta> {
  const response = await fetch(`${REGISTRY_URL}/${encodeURIComponent(name)}`, { signal });
  if (!response.ok) {
    throw new Error(`registry returned ${response.status} ${response.statusText}`);
  }
  const doc = (await response.json()) as {
    'dist-tags'?: Record<string, string>;
    time?: Record<string, string>;
  };
  const latest = doc['dist-tags']?.latest;
  if (!latest || !doc.time) {
    throw new Error('response is missing dist-tags.latest or time');
  }
  return { latest, time: doc.time };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export interface AuditRow {
  name: string;
  pinned: string;
  latest: string;
  majorsBehind: number | null;
  minorsBehind: number | null;
  releasesBehind: number | null;
  pinnedAgeDays: number | null;
  latestAgeDays: number | null;
  error: string | null;
}

async function auditPackage(
  name: string,
  pinnedRaw: string,
  signal: AbortSignal,
): Promise<AuditRow> {
  const base: AuditRow = {
    name,
    pinned: pinnedRaw,
    latest: '?',
    majorsBehind: null,
    minorsBehind: null,
    releasesBehind: null,
    pinnedAgeDays: null,
    latestAgeDays: null,
    error: null,
  };
  try {
    const meta = await fetchRegistryMeta(name, signal);
    const pinned = parseVersion(pinnedRaw);
    const latest = parseVersion(meta.latest);
    if (!pinned || !latest) {
      return { ...base, latest: meta.latest, error: 'could not parse as semver' };
    }
    const now = Date.now();
    const pinnedPublishedAt = meta.time[pinned.raw];
    const latestPublishedAt = meta.time[latest.raw];
    let releasesBehind = 0;
    for (const [version] of Object.entries(meta.time)) {
      if (version === 'created' || version === 'modified') {
        continue;
      }
      const parsed = parseVersion(version);
      if (!parsed || parsed.prerelease) {
        continue;
      }
      if (compareVersions(parsed, pinned) > 0) {
        releasesBehind++;
      }
    }
    return {
      name,
      pinned: pinned.raw,
      latest: latest.raw,
      majorsBehind: latest.major - pinned.major,
      minorsBehind: latest.major === pinned.major ? latest.minor - pinned.minor : null,
      releasesBehind,
      pinnedAgeDays: pinnedPublishedAt
        ? Math.floor((now - Date.parse(pinnedPublishedAt)) / DAY_MS)
        : null,
      latestAgeDays: latestPublishedAt
        ? Math.floor((now - Date.parse(latestPublishedAt)) / DAY_MS)
        : null,
      error: pinnedPublishedAt ? null : 'pinned version not found in registry time map',
    };
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message : String(err) };
  }
}

export function stalenessScore(row: AuditRow): number {
  return (
    (row.majorsBehind ?? 0) * 1_000_000 +
    (row.minorsBehind ?? 0) * 1_000 +
    (row.releasesBehind ?? 0)
  );
}

export function formatAge(days: number | null): string {
  if (days === null) {
    return '?';
  }
  if (days < 1) {
    return 'today';
  }
  if (days < 60) {
    return `${days}d`;
  }
  if (days < 730) {
    return `${Math.round(days / 30)}mo`;
  }
  return `${(days / 365).toFixed(1)}y`;
}

function padCell(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length);
}

export function formatTable(headers: string[], rows: string[][]): string[] {
  const widths = headers.map((header, col) =>
    Math.max(header.length, ...rows.map((row) => row[col].length)),
  );
  const formatRow = (cells: string[]) =>
    cells.map((cell, col) => padCell(cell, widths[col])).join('  ');
  return [
    formatRow(headers),
    widths.map((width) => '-'.repeat(width)).join('  '),
    ...rows.map(formatRow),
  ];
}

async function main(): Promise<void> {
  const topArg = process.argv[2] ? Number(process.argv[2]) : null;
  const top = topArg && Number.isFinite(topArg) && topArg > 0 ? topArg : null;

  const catalog = readCatalog();
  const files = findWorkspacePackageJsonFiles();
  const declared = collectLiteralVersions(files);
  const driftIssues = detectDrift(catalog, declared);

  const packageNames = [...new Set([...Object.keys(catalog), ...declared.keys()])].sort();
  const pins = packageNames
    .map((name) => ({ name, pinned: resolvePinnedVersion(name, catalog, declared) }))
    .filter((entry): entry is { name: string; pinned: string } => entry.pinned !== null);

  process.stdout.write(`Auditing ${pins.length} pinned packages against the npm registry...\n\n`);

  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  const rows = await mapWithConcurrency(pins, CONCURRENCY, ({ name, pinned }) =>
    auditPackage(
      name,
      pinned,
      AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    ),
  );

  const ok = rows.filter((row) => !row.error);
  const failed = rows.filter((row) => row.error);
  const upToDate = ok.filter((row) => stalenessScore(row) === 0);
  const majorBehind = ok.filter((row) => (row.majorsBehind ?? 0) > 0);

  const lines: string[] = [];
  lines.push('SUMMARY');
  lines.push(`  packages audited:        ${rows.length}`);
  lines.push(`  up to date:               ${upToDate.length}`);
  lines.push(`  behind on a major:        ${majorBehind.length}`);
  lines.push(`  version drift detected:   ${driftIssues.length}`);
  lines.push(`  lookup failures:          ${failed.length}`);
  lines.push('');

  if (driftIssues.length > 0) {
    lines.push('VERSION DRIFT (same package pinned to different versions in different places)');
    for (const issue of driftIssues) {
      lines.push(`  ${issue.name}`);
      for (const pin of issue.pins) {
        lines.push(`    ${pin.version}  <-  ${pin.sources.join(', ')}`);
      }
    }
    lines.push('');
  }

  const sorted = ok
    .filter((row) => stalenessScore(row) > 0)
    .sort((a, b) => {
      const scoreDiff = stalenessScore(b) - stalenessScore(a);
      if (scoreDiff !== 0) {
        return scoreDiff;
      }
      return (b.pinnedAgeDays ?? 0) - (a.pinnedAgeDays ?? 0);
    });
  const shown = top ? sorted.slice(0, top) : sorted;

  lines.push(
    `STALE PACKAGES, most stale first${top ? ` (top ${top} of ${sorted.length})` : ` (${sorted.length})`}`,
  );
  if (shown.length === 0) {
    lines.push('  none - everything is at the latest version.');
    lines.push('');
  } else {
    lines.push(
      ...formatTable(
        [
          'PACKAGE',
          'PINNED',
          'LATEST',
          'dMAJOR',
          'dMINOR',
          'RELEASES BEHIND',
          'PINNED AGE',
          'LATEST RELEASED',
        ],
        shown.map((row) => [
          row.name,
          row.pinned,
          row.latest,
          String(row.majorsBehind ?? '-'),
          row.minorsBehind === null ? '-' : String(row.minorsBehind),
          String(row.releasesBehind ?? '-'),
          formatAge(row.pinnedAgeDays),
          formatAge(row.latestAgeDays),
        ]),
      ),
    );
    lines.push('');
  }

  if (failed.length > 0) {
    lines.push('LOOKUP FAILURES (skipped)');
    for (const row of failed) {
      lines.push(`  ${row.name} (pinned ${row.pinned}): ${row.error}`);
    }
    lines.push('');
  }

  process.stdout.write(lines.join('\n') + '\n');
}

// Guard so importing this module for its pure helpers (unit tests) doesn't
// also trigger a live npm-registry audit.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}

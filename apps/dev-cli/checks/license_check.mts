import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { execOpts, rootDir } from './check_context.mts';

/**
 * Licenses that are unconditionally allowed: permissive licenses compatible
 * with redistribution under Apache-2.0, plus MPL-2.0 (file-level copyleft
 * only — fine when used as an unmodified dependency).
 */
const ALLOWED_LICENSES = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC-BY-4.0',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MIT-0',
  'MPL-2.0',
  'OFL-1.1',
  'Python-2.0',
  'Unlicense',
  'WTFPL',
]);

/**
 * Compound SPDX expressions that resolve to an allowed license. Matched as
 * a full string — we don't parse SPDX expressions, since the surface is
 * small enough to enumerate and being explicit avoids accidentally
 * accepting something like `MIT AND GPL-3.0`.
 */
const ALLOWED_COMPOUND_EXPRESSIONS = new Set([
  '(MIT OR CC0-1.0)',
  'Apache-2.0 AND MIT',
  'MIT OR Apache-2.0',
]);

/**
 * Per-package exceptions for licenses outside the allowlist. Each exception
 * must document the SPDX id we expect and the reasoning. The checker fails
 * if the package's actual license drifts from the expected one, so a
 * relicensing upstream will surface here for review.
 */
type LicenseException = { license: string; reason: string };
const PACKAGE_EXCEPTIONS: Record<string, LicenseException> = {
  // Lighthouse's dependency labels its shipped three-clause BSD license as "BSD".
  'parse-cache-control': {
    license: 'BSD',
    reason: 'The published LICENSE contains the three-clause BSD terms, allowed as BSD-3-Clause.',
  },
  // libvips native binary used by `sharp`. LGPL-3.0 permits dynamic linking
  // by non-LGPL code; we redistribute the binary unmodified.
  '@img/sharp-libvips-darwin-arm64': {
    license: 'LGPL-3.0-or-later',
    reason: 'Prebuilt libvips binary, dynamically linked, unmodified.',
  },
  '@img/sharp-libvips-darwin-x64': {
    license: 'LGPL-3.0-or-later',
    reason: 'Prebuilt libvips binary, dynamically linked, unmodified.',
  },
  '@img/sharp-libvips-linux-arm64': {
    license: 'LGPL-3.0-or-later',
    reason: 'Prebuilt libvips binary, dynamically linked, unmodified.',
  },
  '@img/sharp-libvips-linux-x64': {
    license: 'LGPL-3.0-or-later',
    reason: 'Prebuilt libvips binary, dynamically linked, unmodified.',
  },
  '@img/sharp-libvips-linuxmusl-arm64': {
    license: 'LGPL-3.0-or-later',
    reason: 'Prebuilt libvips binary, dynamically linked, unmodified.',
  },
  '@img/sharp-libvips-linuxmusl-x64': {
    license: 'LGPL-3.0-or-later',
    reason: 'Prebuilt libvips binary, dynamically linked, unmodified.',
  },
  // elkjs ships as a precompiled JS bundle from Java sources. EPL-2.0 is a
  // weak file-level copyleft; using the published artifact unmodified does
  // not extend EPL obligations to consumer code.
  elkjs: {
    license: 'EPL-2.0',
    reason: 'Used unmodified as a runtime library; EPL-2.0 weak copyleft scope.',
  },
  // First-party Anthropic SDK that powers the in-browser agent panel. Published
  // under Anthropic's proprietary Commercial Terms (package.json declares
  // "SEE LICENSE IN README.md", which pnpm reports as `Unknown`), not an OSI
  // license. Noemata depends on it but does not redistribute it: the bundles
  // leave it external (`UNBUNDLABLE_PACKAGES`), and the consumer's install
  // pulls it from the npm registry. It is allowlisted here as a documented
  // exception because the scanner can't classify a proprietary license. The
  // `*-{platform}-{arch}` packages are its prebuilt native binaries, resolved
  // the same way under the same terms.
  //
  // TODO: move this from noemata-app's `dependencies` to `optionalDependencies`
  // so compliance-sensitive consumers can `npm i noemata --omit=optional` and
  // get core Noemata without pulling the proprietary package, and a yanked/
  // unavailable SDK doesn't fail the whole install (the panel already lazy-loads
  // it). Coordinated change: include `optionalDependencies` in build_server.ts's
  // `directDeps` (else it gets inlined and the native-addon guard fails), and
  // emit it under `optionalDependencies` in build_cli.ts's published manifest.
  '@anthropic-ai/claude-agent-sdk': {
    license: 'Unknown',
    reason: 'First-party Anthropic SDK; proprietary Commercial Terms, not redistributed.',
  },
  '@anthropic-ai/claude-agent-sdk-darwin-arm64': {
    license: 'Unknown',
    reason: 'Anthropic SDK native binary; same proprietary terms, not redistributed.',
  },
  '@anthropic-ai/claude-agent-sdk-darwin-x64': {
    license: 'Unknown',
    reason: 'Anthropic SDK native binary; same proprietary terms, not redistributed.',
  },
  '@anthropic-ai/claude-agent-sdk-linux-arm64': {
    license: 'Unknown',
    reason: 'Anthropic SDK native binary; same proprietary terms, not redistributed.',
  },
  '@anthropic-ai/claude-agent-sdk-linux-arm64-musl': {
    license: 'Unknown',
    reason: 'Anthropic SDK native binary; same proprietary terms, not redistributed.',
  },
  '@anthropic-ai/claude-agent-sdk-linux-x64': {
    license: 'Unknown',
    reason: 'Anthropic SDK native binary; same proprietary terms, not redistributed.',
  },
  '@anthropic-ai/claude-agent-sdk-linux-x64-musl': {
    license: 'Unknown',
    reason: 'Anthropic SDK native binary; same proprietary terms, not redistributed.',
  },
  '@anthropic-ai/claude-agent-sdk-win32-arm64': {
    license: 'Unknown',
    reason: 'Anthropic SDK native binary; same proprietary terms, not redistributed.',
  },
  '@anthropic-ai/claude-agent-sdk-win32-x64': {
    license: 'Unknown',
    reason: 'Anthropic SDK native binary; same proprietary terms, not redistributed.',
  },
};

type PackageEntry = {
  name: string;
  versions: string[];
  paths: string[];
  license: string;
  author?: string;
  homepage?: string;
  description?: string;
};

type LicensesOutput = Record<string, PackageEntry[]>;

type Args = {
  write: boolean;
  writePath: string;
  prod: boolean;
};

function parseArgs(argv: string[]): Args {
  const write = argv.includes('--write');
  const prod = argv.includes('--prod');
  const writeIndex = argv.indexOf('--write');
  const next = write ? argv[writeIndex + 1] : undefined;
  const writePath = next !== undefined && !next.startsWith('--') ? next : 'THIRD_PARTY_NOTICES';
  return { write, writePath, prod };
}

function fetchLicenses(prod: boolean): LicensesOutput {
  const args = ['licenses', 'list', '--json', '--long'];
  if (prod) {
    args.push('--prod');
  }
  const result = spawnSync('pnpm', args, {
    ...execOpts,
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
  });

  if (result.status !== 0) {
    throw new Error(`'pnpm licenses list' exited with status ${result.status}`);
  }

  const parsed: unknown = JSON.parse(result.stdout);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error("Unexpected shape from 'pnpm licenses list --json'");
  }
  if ('error' in parsed) {
    throw new Error(`pnpm reported an error: ${JSON.stringify(parsed)}`);
  }
  return parsed as LicensesOutput;
}

type Violation = {
  name: string;
  versions: string[];
  license: string;
  reason: string;
};

function classify(license: string, pkg: PackageEntry): Violation | null {
  if (ALLOWED_LICENSES.has(license) || ALLOWED_COMPOUND_EXPRESSIONS.has(license)) {
    return null;
  }

  const exception = PACKAGE_EXCEPTIONS[pkg.name];
  if (exception !== undefined) {
    if (exception.license === license) {
      return null;
    }
    return {
      name: pkg.name,
      versions: pkg.versions,
      license,
      reason: `Exception expected license '${exception.license}' but found '${license}'.`,
    };
  }

  return {
    name: pkg.name,
    versions: pkg.versions,
    license,
    reason: 'License not in allowlist and no per-package exception is configured.',
  };
}

function formatViolations(violations: Violation[]): string {
  const byLicense = new Map<string, Violation[]>();
  for (const v of violations) {
    const list = byLicense.get(v.license) ?? [];
    list.push(v);
    byLicense.set(v.license, list);
  }

  const sections: string[] = [];
  for (const [license, items] of [...byLicense].sort(([a], [b]) => a.localeCompare(b))) {
    const lines = items
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((item) => `  - ${item.name}@${item.versions.join(', ')} — ${item.reason}`);
    sections.push(`License: ${license}\n${lines.join('\n')}`);
  }
  return sections.join('\n\n');
}

/**
 * Reads the LICENSE-like and NOTICE files shipped inside a package directory.
 * Returns the first matching LICENSE file by case-insensitive name and the
 * NOTICE file if present (Apache-2.0 §4(d) requires propagating it).
 */
function readPackageNotices(pkgPath: string): { license: string | null; notice: string | null } {
  let entries: string[];
  try {
    entries = readdirSync(pkgPath);
  } catch {
    return { license: null, notice: null };
  }

  const licensePatterns = /^(licen[cs]e|copying)(\..+)?$/i;
  const noticePattern = /^notice(\..+)?$/i;

  const licenseFiles = entries.filter((e) => licensePatterns.test(e)).sort();
  const noticeFiles = entries.filter((e) => noticePattern.test(e)).sort();

  const readSafe = (name: string): string | null => {
    try {
      return readFileSync(path.join(pkgPath, name), 'utf8').trim();
    } catch {
      return null;
    }
  };

  return {
    license: licenseFiles.length > 0 ? readSafe(licenseFiles[0]) : null,
    notice: noticeFiles.length > 0 ? readSafe(noticeFiles[0]) : null,
  };
}

function formatNoticesEntry(license: string, pkg: PackageEntry): string {
  const divider = '='.repeat(80);
  const versions = pkg.versions.join(', ');
  const header = [
    divider,
    `${pkg.name}@${versions}`,
    `License: ${license}`,
    pkg.homepage !== undefined ? `Homepage: ${pkg.homepage}` : null,
    pkg.author !== undefined ? `Author: ${pkg.author}` : null,
  ]
    .filter((line) => line !== null)
    .join('\n');

  // Picking the first resolved path is fine: pnpm hard-links every install of
  // the same version to a single store entry, so all paths share the LICENSE.
  const { license: licenseText, notice } = readPackageNotices(pkg.paths[0] ?? '');

  const body = [
    licenseText ?? `(no LICENSE file shipped in package; license declared as ${license})`,
    notice !== null ? `\nNOTICE:\n${notice}` : null,
  ]
    .filter((line) => line !== null)
    .join('\n');

  return `${header}\n\n${body}\n`;
}

function buildNotices(licenses: LicensesOutput, prod: boolean): string {
  const entries: { sortKey: string; text: string }[] = [];
  for (const [license, packages] of Object.entries(licenses)) {
    for (const pkg of packages) {
      entries.push({
        sortKey: pkg.name.toLowerCase(),
        text: formatNoticesEntry(license, pkg),
      });
    }
  }
  entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  const scope = prod ? 'production dependencies' : 'all dependencies (production and development)';
  const preamble = [
    'THIRD-PARTY NOTICES',
    '',
    `This file lists ${entries.length} third-party packages (${scope}) that Noemata`,
    'bundles or installs as dependencies, together with their license terms and any',
    'NOTICE files required by their respective licenses. Noemata does not bundle',
    '@anthropic-ai/claude-agent-sdk; npm installs it under its own terms. Generated',
    'by apps/dev-cli/checks/license_check.mts — do not edit by hand.',
    '',
  ].join('\n');

  return `${preamble}\n${entries.map((e) => e.text).join('\n')}`;
}

const args = parseArgs(process.argv.slice(2));
const licenses = fetchLicenses(args.prod);
const violations: Violation[] = [];
let packageCount = 0;

for (const [license, packages] of Object.entries(licenses)) {
  for (const pkg of packages) {
    packageCount++;
    const violation = classify(license, pkg);
    if (violation !== null) {
      violations.push(violation);
    }
  }
}

if (violations.length > 0) {
  process.stderr.write(
    `Disallowed third-party licenses (${violations.length} package(s)):\n\n` +
      formatViolations(violations) +
      `\n\nTo resolve: remove the offending dependency, replace it with a permissively-licensed\n` +
      `alternative, or add a documented exception to PACKAGE_EXCEPTIONS in\n` +
      `apps/dev-cli/checks/license_check.mts (legal review required).\n`,
  );
  process.exit(1);
}

const scopeLabel = args.prod ? 'production' : 'all';
process.stdout.write(
  `OK: ${packageCount} ${scopeLabel} dependencies checked, all licenses are allowed.\n`,
);

if (args.write) {
  const notices = buildNotices(licenses, args.prod);
  const absolutePath = path.isAbsolute(args.writePath)
    ? args.writePath
    : path.join(rootDir, args.writePath);
  writeFileSync(absolutePath, notices);
  process.stdout.write(
    `Wrote ${packageCount} third-party notices to ${path.relative(rootDir, absolutePath)}.\n`,
  );
}

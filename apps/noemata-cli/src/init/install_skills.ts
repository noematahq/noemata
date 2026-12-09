import type { Dirent } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import * as clack from '@clack/prompts';
import {
  type SkillHost,
  type SkillsSelection,
} from '@noemata/project-config/integrations/skill_host.ts';
import { resolveRepoRoot } from '../project/repo_root.ts';
import { dirExists } from '../util/dir_exists.ts';
import {
  detectSkillHostDestinations,
  resolveSkillHostDestinations,
  type SkillHostDestination,
} from './skill_hosts/detect_skill_hosts.ts';
import {
  type InstalledFile,
  type PackFile,
  removeWithinDir,
  toPosix,
  writePackFile,
} from './pack_io.ts';

/**
 * Prefix that marks a skill directory as Noemata-owned. Skills install flat —
 * `<host>/skills/<noemata-id>/SKILL.md` — so agents discover them as direct
 * children (Claude Code, Cursor, … only scan one level deep). The `noemata-`
 * prefix is what lets install/removal find Noemata's skills without touching
 * the user's own skills in the same directory.
 */
export const NOEMATA_SKILL_PREFIX = 'noemata-';
/** Earlier versions installed under a single `@noemata/` namespace dir; cleaned up on upgrade. */
const LEGACY_NAMESPACE_DIR = '@noemata';
const SKILL_MARKER = 'SKILL.md';

export interface InstallSkillsOptions {
  /**
   * Restrict the install to these specific hosts, forced regardless of
   * detection (the `integrations.skills` pin). When omitted, install to
   * every detected host.
   */
  hosts?: SkillHost[];
  /**
   * `every` (the default) removes every Noemata skill that no source provides
   * any more. `given` removes stale files only inside the given sources'
   * skills, so installing one integration's skills leaves the others in place.
   */
  stale?: 'every' | 'given';
}

export interface InstallSkillsResult {
  /** Aggregate counts across every destination. */
  written: number;
  skipped: number;
  removed: number;
  /** Number of destinations the install actually touched. */
  destinations: number;
}

/**
 * A single skill discovered under the source `skills/` tree. `id` is the
 * skill's directory name (a single path segment); it doubles as the install
 * directory name under each destination and must be {@link NOEMATA_SKILL_PREFIX}-
 * prefixed.
 */
export interface DiscoveredSkill {
  id: string;
  files: PackFile[];
}

/**
 * Install (or refresh) the skills under every `sourceDirs` entry into each
 * destination. Files end up flat at
 * `<gitRoot>/<dest.dirRelativeToRoot>/<skill-id>/...` so agents discover them
 * as direct children. Every skill id is {@link NOEMATA_SKILL_PREFIX}-prefixed,
 * which is how install/removal tells Noemata's skill dirs apart from the
 * user's own in the same `skills/` folder, and unique across the sources.
 *
 * Writes are sha256-keyed (unchanged files are skipped, avoiding mtime churn).
 * On each run, Noemata-owned skill dirs no source provides any more are swept
 * as stale, and any legacy `@noemata/` install is migrated away. The sweep
 * spans every source at once, which is why one call takes them all: a call
 * per source would treat the other sources' skills as stale. Destinations are
 * independent, so adding a host later doesn't perturb others.
 */
export async function installSkills(
  sourceDirs: readonly string[],
  projectDir: string,
  options: InstallSkillsOptions = {},
): Promise<InstallSkillsResult> {
  // Independent: the source tree reads, the `git rev-parse` for the root, and
  // the host PATH probes share no inputs, so they overlap rather than queue.
  const [skillSets, plan] = await Promise.all([
    Promise.all(sourceDirs.map((sourceDir) => discoverSkills(sourceDir))),
    planSkillsInstall(projectDir, options.hosts),
  ]);
  const sourceOf = new Map<string, string>();
  skillSets.forEach((set, index) => {
    for (const skill of set) {
      if (!skill.id.startsWith(NOEMATA_SKILL_PREFIX)) {
        throw new Error(
          `Skill "${skill.id}" must start with "${NOEMATA_SKILL_PREFIX}" so Noemata can ` +
            'own its flat install directory for clean install/removal.',
        );
      }
      const previous = sourceOf.get(skill.id);
      if (previous !== undefined) {
        throw new Error(
          `Skill "${skill.id}" is shipped by both ${previous} and ${sourceDirs[index]}.`,
        );
      }
      sourceOf.set(skill.id, sourceDirs[index]);
    }
  });
  const skills = skillSets.flat().sort((a, b) => a.id.localeCompare(b.id));
  const { destinations } = plan;

  const result: InstallSkillsResult = {
    written: 0,
    skipped: 0,
    removed: 0,
    destinations: destinations.length,
  };

  for (const destination of destinations) {
    const counts = await syncDestination(destination, skills, options.stale ?? 'every');
    result.written += counts.written;
    result.skipped += counts.skipped;
    result.removed += counts.removed;
  }

  logSummary('Skills', destinations, result.written, result.removed);

  return result;
}

/**
 * Remove every Noemata-installed skill directory under the install root,
 * regardless of whether the destination is still in the current host registry.
 * Used when the user opts out of `noemata` after enabling it — we clean
 * up `.claude/skills/noemata-*` (and any legacy `@noemata/`) even if the user
 * has since uninstalled the host, AND across hosts dropped from the registry
 * between versions.
 *
 * The discovery is filesystem-based rather than registry-based: we scan every
 * `<root>/.X/skills/` for `noemata-`-prefixed dirs (and the legacy namespace),
 * so a renamed/removed host still gets its old install cleaned up. The user's
 * own (non-prefixed) skills are never touched.
 *
 * Known limitation: if the user moved their workspace to a different git root,
 * the prior install at the OLD root is unreachable from here.
 */
export async function removeSkills(projectDir: string): Promise<{ removed: number }> {
  const root = await resolveRepoRoot(projectDir);
  const ownedDirs = await findOwnedSkillDirs(root);

  const counts = await Promise.all(
    ownedDirs.map(async (ownedDir) => {
      const fileCount = (await listFilesUnder(ownedDir)).length;
      await fsp.rm(ownedDir, { recursive: true, force: true });
      return fileCount;
    }),
  );
  const totalRemoved = counts.reduce((sum, n) => sum + n, 0);

  if (totalRemoved > 0) {
    clack.log.info(
      `Removed ${totalRemoved} Noemata skill file${totalRemoved === 1 ? '' : 's'} across opted-out destinations.`,
    );
  }

  return { removed: totalRemoved };
}

/**
 * Scan `<root>/.X/skills/` (every dot-prefixed host) for Noemata-owned skill
 * dirs — those named `noemata-*`, plus the legacy `@noemata/` namespace dir —
 * and return their absolute paths. Registry-independent, so installs at hosts
 * dropped between versions still get cleaned up.
 */
async function findOwnedSkillDirs(root: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const perHost = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('.'))
      .map(async (entry) => {
        const skillsDir = path.join(root, entry.name, 'skills');
        const owned = await listOwnedSkillDirs(skillsDir);
        // Include the legacy single-namespace dir so opting out cleans up pre-flat installs.
        const legacy = path.join(skillsDir, LEGACY_NAMESPACE_DIR);
        if (await dirExists(legacy)) {
          owned.push(legacy);
        }
        return owned;
      }),
  );
  return perHost.flat();
}

/** Absolute paths of the Noemata-owned (`noemata-*`) skill dirs directly under `skillsDir`. */
async function listOwnedSkillDirs(skillsDir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fsp.readdir(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(NOEMATA_SKILL_PREFIX))
    .map((entry) => path.join(skillsDir, entry.name));
}

/** Posix-relative paths of every file under `dir` (recursive); empty if `dir` is absent. */
async function listFilesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(rel: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await fsp.readdir(path.join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    await Promise.all(
      entries.map(async (entry) => {
        const childRel = rel ? path.join(rel, entry.name) : entry.name;
        if (entry.isDirectory()) {
          await walk(childRel);
        } else if (entry.isFile()) {
          out.push(toPosix(childRel));
        }
      }),
    );
  }
  await walk('');
  return out;
}

interface ResolvedDestination extends SkillHostDestination {
  /** Absolute path to this host's `skills/` dir, under which each skill installs flat. */
  skillsDir: string;
}

/**
 * Translate a resolved {@link SkillsSelection} into the host filter
 * {@link planSkillsInstall} expects: `undefined` (every detected host) for
 * `true`, or the explicit host list for a pin. `false` means no install at all
 * and is handled by the caller, so it never reaches here.
 */
export function toSkillHostFilter(skills: SkillsSelection): SkillHost[] | undefined {
  if (typeof skills === 'boolean') {
    return undefined;
  }
  return typeof skills === 'string' ? [skills] : skills;
}

/** Where a skills install would land — see {@link planSkillsInstall}. */
export interface SkillsInstallPlan {
  /** The anchor: the repository root, else the project directory. */
  root: string;
  destinations: ResolvedDestination[];
}

/**
 * Work out where this project's skills would install, without writing anything.
 *
 * With no host pin: the universal `.agents/skills/` (always) plus every
 * proprietary host whose binary is detected on PATH — exactly the set
 * {@link detectSkillHostDestinations} returns. With an explicit pin
 * (`integrations.skills`): exactly those hosts, forced regardless of
 * detection. Each is anchored at the install root and created if missing, so
 * even a fresh project gets the universal location that Agent Skills-compatible
 * hosts read — not just the proprietary dir of whichever agent happens to be
 * installed.
 *
 * Exported because the answer is needed before the write as well as during it:
 * the wizard names these paths when it asks whether to install skills at all.
 * Both must ask this function — a second derivation drifts, and the question
 * then names hosts the install would skip.
 */
export async function planSkillsInstall(
  projectDir: string,
  hosts: SkillHost[] | undefined,
): Promise<SkillsInstallPlan> {
  const [root, selected] = await Promise.all([
    resolveRepoRoot(projectDir),
    hosts ? resolveSkillHostDestinations(hosts) : detectSkillHostDestinations(),
  ]);
  return {
    root,
    destinations: selected.map((host) => ({
      ...host,
      skillsDir: path.join(root, host.dirRelativeToRoot),
    })),
  };
}

async function syncDestination(
  destination: ResolvedDestination,
  skills: DiscoveredSkill[],
  stale: 'every' | 'given',
): Promise<{ written: number; skipped: number; removed: number }> {
  // Each skill's files are written under `<skill-id>/<file-rel-path>`.
  // Collapse the per-skill tree to a flat list of `PackFile`s keyed by their
  // destination-relative path so the sha256 short-circuit doesn't need to know
  // about skill boundaries.
  const skillsDir = destination.skillsDir;
  const packFiles: PackFile[] = skills.flatMap((skill) =>
    skill.files.map((file) => ({
      relPath: toPosix(path.posix.join(skill.id, file.relPath)),
      contents: file.contents,
    })),
  );
  const desired = new Set(packFiles.map((file) => file.relPath));

  const installed: InstalledFile[] = await Promise.all(
    packFiles.map((file) => writePackFile(skillsDir, file)),
  );
  const written = installed.filter((file) => file.written).length;
  const skipped = installed.length - written;

  // Sweep stale files within OUR skill dirs only (`noemata-*`) — a dropped
  // skill or a renamed file — never touching the user's own skills alongside.
  const given = new Set(skills.map((skill) => skill.id));
  const existing = await listOwnedSkillFiles(skillsDir);
  const removed = existing.filter(
    (rel) => !desired.has(rel) && (stale === 'every' || given.has(rel.split('/')[0] ?? '')),
  );
  await Promise.all(removed.map((rel) => removeWithinDir(skillsDir, rel)));

  // Migrate away from the legacy single-namespace install (`<skills>/@noemata/`).
  const legacyDir = path.join(skillsDir, LEGACY_NAMESPACE_DIR);
  let legacyRemoved = 0;
  if (await dirExists(legacyDir)) {
    legacyRemoved = (await listFilesUnder(legacyDir)).length;
    await fsp.rm(legacyDir, { recursive: true, force: true });
  }

  return { written, skipped, removed: removed.length + legacyRemoved };
}

/**
 * Posix-relative paths (relative to `skillsDir`) of every file inside the
 * Noemata-owned skill dirs (`noemata-*`). Scopes stale-sweeping to our own
 * installs so a user's sibling skills are never considered.
 */
async function listOwnedSkillFiles(skillsDir: string): Promise<string[]> {
  const ownedDirs = await listOwnedSkillDirs(skillsDir);
  const perDir = await Promise.all(
    ownedDirs.map(async (ownedDir) => {
      const dirName = path.basename(ownedDir);
      const files = await listFilesUnder(ownedDir);
      return files.map((rel) => toPosix(path.posix.join(dirName, rel)));
    }),
  );
  return perDir.flat();
}

/**
 * A skill is a single directory directly under `sourceDir` that contains a
 * `SKILL.md`; the directory name is the skill id (and the agent-facing skill
 * name). Skills are flat — never nested or grouped under category folders — to
 * match the Agent Skills layout (one directory per skill). All files inside a
 * skill dir are copied verbatim (markdown, scripts, example data), since a
 * skill's own supporting files may live in subdirectories.
 *
 * Throws when a `SKILL.md` is found anywhere but a direct child directory
 * (nesting), or when a skill name isn't `[a-z0-9-]` lowercase-with-hyphens — so
 * a malformed skill is caught at author/install time, not silently shipped.
 */
export async function discoverSkills(sourceDir: string): Promise<DiscoveredSkill[]> {
  const markers = await findSkillMarkers(sourceDir, '');

  for (const marker of markers) {
    if (marker.split('/').length !== 2) {
      throw new Error(
        `Skill "${marker}" is nested. Each skill must be a single directory ` +
          `with a ${SKILL_MARKER} placed directly under the skills directory — ` +
          'no nesting or category folders.',
      );
    }
  }

  const skills = await Promise.all(
    markers.map(async (marker) => {
      const id = path.posix.dirname(marker);
      validateSkillName(id);
      const absSkillDir = path.join(sourceDir, id);
      const files = await collectSkillFiles(absSkillDir, '');
      files.sort((a, b) => a.relPath.localeCompare(b.relPath));
      return { id, files };
    }),
  );
  return skills.sort((a, b) => a.id.localeCompare(b.id));
}

/** Skill names: lowercase letters, numbers, and single hyphens (no underscores). */
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SKILL_NAME_MAX = 64;
const SKILL_RESERVED_WORDS = ['anthropic', 'claude'];

/**
 * Enforce the Agent Skills name rules on a skill's directory name: lowercase
 * letters / numbers / hyphens only (no underscores), at most {@link SKILL_NAME_MAX}
 * characters, and free of reserved words. Throws a clear error otherwise.
 */
function validateSkillName(name: string): void {
  if (!SKILL_NAME_RE.test(name)) {
    throw new Error(
      `Invalid skill name "${name}": use only lowercase letters, numbers, and ` +
        'hyphens (no underscores, spaces, or uppercase).',
    );
  }
  if (name.length > SKILL_NAME_MAX) {
    throw new Error(`Skill name "${name}" exceeds ${SKILL_NAME_MAX} characters.`);
  }
  const reserved = SKILL_RESERVED_WORDS.find((word) => name.includes(word));
  if (reserved) {
    throw new Error(`Skill name "${name}" contains the reserved word "${reserved}".`);
  }
}

/** Posix-relative paths of every `SKILL.md` under `rootDir` (recursive); empty if absent. */
async function findSkillMarkers(rootDir: string, relDir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fsp.readdir(path.join(rootDir, relDir), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }

  const nested = await Promise.all(
    entries.map(async (entry): Promise<string[]> => {
      const rel = relDir ? toPosix(path.join(relDir, entry.name)) : entry.name;
      if (entry.isDirectory()) {
        return findSkillMarkers(rootDir, rel);
      }
      return entry.isFile() && entry.name === SKILL_MARKER ? [rel] : [];
    }),
  );
  return nested.flat();
}

/** All files under a skill directory, copied verbatim (supporting files may nest in subdirs). */
async function collectSkillFiles(skillDirAbs: string, relSubdir: string): Promise<PackFile[]> {
  const entries = await fsp.readdir(path.join(skillDirAbs, relSubdir), { withFileTypes: true });
  const results = await Promise.all(
    entries.map(async (entry): Promise<PackFile[]> => {
      const childRel = relSubdir ? path.join(relSubdir, entry.name) : entry.name;
      if (entry.isDirectory()) {
        return collectSkillFiles(skillDirAbs, childRel);
      }
      if (!entry.isFile()) {
        return [];
      }
      const contents = await fsp.readFile(path.join(skillDirAbs, childRel));
      return [{ relPath: toPosix(childRel), contents }];
    }),
  );
  return results.flat();
}

function logSummary(
  label: string,
  destinations: ResolvedDestination[],
  written: number,
  removed: number,
): void {
  if (written === 0 && removed === 0) {
    return;
  }
  const parts: string[] = [];
  if (written > 0) {
    parts.push(`wrote ${written} file${written === 1 ? '' : 's'}`);
  }
  if (removed > 0) {
    parts.push(`removed ${removed} stale file${removed === 1 ? '' : 's'}`);
  }
  const destLabels = destinations.map((d) => d.label).join(', ');
  clack.log.success(`${label}: ${parts.join(', ')} (${destLabels}).`);
}

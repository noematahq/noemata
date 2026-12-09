import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type * as ClackPrompts from '@clack/prompts';
import { log } from '@clack/prompts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { ROOT_LAYER_PACK_ID } from '@noemata/frames/shared/store/core_packs.ts';
import type * as LoadIntegrations from '../integrations/load_integrations.ts';
import { withStandInDefinition } from '../testing/stand_in_integration.ts';

/** The package name the stand-in carries when it plays an integration installed from npm. */
const PACKAGE = '@acme/noemata-codex';

const standIn = vi.hoisted(() => ({
  editPath: '',
  available: true,
  source: 'vendored' as 'vendored' | 'package',
  packageName: '' as string,
  skillsDir: null as string | null,
  probeError: null as string | null,
  notes: [] as string[],
}));

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClackPrompts>()),
  log: { info: vi.fn(), warn: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

// Replace Codex's entry module with one that writes to a temporary path. The
// test can then observe the full contribution without changing the user's
// Codex config. Required integrations still install for the pack tests below.
vi.mock('../integrations/load_integrations.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof LoadIntegrations>();
  return {
    ...actual,
    loadProjectIntegrations: async (projectDir: string, installedIds: readonly string[]) => {
      const loaded = await actual.loadProjectIntegrations(projectDir, installedIds);
      return {
        ...loaded,
        integrations: withStandInDefinition(
          loaded.integrations,
          'codex',
          {
            probe: async () => {
              if (standIn.probeError !== null) {
                throw new Error(standIn.probeError);
              }
              return { available: standIn.available, meta: {} };
            },
            contribute: () => ({
              notes: standIn.notes,
              installSuggestions: standIn.available
                ? []
                : [
                    {
                      subject: 'Codex',
                      description: 'Codex writes the transcripts this integration reads.',
                      required: true,
                      methods: [{ id: 'npm', label: 'npm', command: 'npm i -g @openai/codex' }],
                    },
                  ],
              fileEdits: [
                {
                  path: standIn.editPath,
                  description: 'Enable Codex native OTLP telemetry pointed at noemata',
                  compute: () => '{"telemetry":true}\n',
                },
              ],
            }),
          },
          // The stand-in ships no pack, so the sweep tests observe an enabled
          // integration whose pack directory is stale. As a package it comes
          // from npm under its own name.
          {
            framesDir: null,
            skillsDir: standIn.skillsDir,
            source: standIn.source,
            ...(standIn.source === 'package' ? { packageName: standIn.packageName } : {}),
          },
        ),
      };
    },
  };
});

vi.mock('./install_skills.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof InstallSkills>()),
  installSkills: vi.fn(async () => ({ written: 0, skipped: 0, removed: 0, destinations: 0 })),
}));

// Keep the real installer by default so pack tests exercise file writes.
vi.mock('./install_frame_packs.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof InstallFramePacks>();
  return { ...actual, installFramePacks: vi.fn(actual.installFramePacks) };
});

import * as findGitRootModule from '../project/find_git_root.ts';
import type * as InstallFramePacks from './install_frame_packs.ts';
import type * as InstallSkills from './install_skills.ts';
import { installSkills } from './install_skills.ts';
import { installFramePacks } from './install_frame_packs.ts';
import { applyIntegrationEdits } from './apply_integrations.ts';

describe('applyIntegrationEdits', () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-apply-'));
  });

  afterEach(async () => {
    await fsp.rm(projectDir, { recursive: true, force: true });
  });

  /** The pack directories the run left under `@frames/`. */
  async function installedPackDirs(config: Project['config']): Promise<string[]> {
    const project: Project = {
      dir: projectDir,
      name: 'test',
      config,
      local: {},
      worktreeName: null,
    };
    // Skills are host-detected and land outside `@frames/`; the packs are what
    // "required" is about, so leave them out of the run.
    await applyIntegrationEdits(project, { only: null, skills: false });
    const entries = await fsp.readdir(path.join(projectDir, '@frames'));
    return entries.filter((name) => name !== ROOT_LAYER_PACK_ID).sort();
  }

  it('installs the required packs for a project that enables nothing', async () => {
    expect(
      await installedPackDirs({
        collect: { collector: { binary: {} } },
        integrations: { installed: {} },
      }),
    ).toEqual(['@clickhouse', '@core', '@noemata', '@opentelemetry']);
  });

  it('installs them for a project with no collect section at all', async () => {
    // No collector means no receivers to wire, but the docs and the semantic
    // layer are still what the workspace is built on.
    expect(await installedPackDirs({})).toEqual([
      '@clickhouse',
      '@core',
      '@noemata',
      '@opentelemetry',
    ]);
  });

  /**
   * An integration that stops shipping a pack leaves the same orphan as one
   * that is disabled — the stand-in `codex` above contributes only a file edit
   * — so `remove_orphans` sweeps it on the same terms. Required packs stay:
   * they install on the collector-independent path and never reach this set.
   */
  it('sweeps a pack an enabled integration no longer ships', async () => {
    standIn.editPath = path.join(projectDir, 'codex-settings.json');
    const packDir = await fsp.mkdtemp(path.join(projectDir, 'pack-'));
    await fsp.writeFile(
      path.join(packDir, 'index.frame.json'),
      JSON.stringify({ view: { tables: {} } }),
      'utf-8',
    );
    await installFramePacks(
      [
        {
          integrationId: 'codex',
          version: '1.2.3',
          packDir: '@codex',
          integrationName: 'Codex',
          integrationIcon: null,
          pack: { dir: packDir },
        },
      ],
      projectDir,
    );

    expect(
      await installedPackDirs({
        collect: { collector: { binary: {} } },
        integrations: { installed: { codex: {} }, remove_orphans: true },
      }),
    ).toEqual(['@clickhouse', '@core', '@noemata', '@opentelemetry']);
  });

  /**
   * A listed package that cannot load right now (a fresh clone before the
   * install, a CLI outside its compatibility range) is still the user's
   * choice, so its pack is not an orphan.
   */
  it('keeps the pack of an installed package that fails to load', async () => {
    const packDir = await fsp.mkdtemp(path.join(projectDir, 'pack-'));
    await fsp.writeFile(
      path.join(packDir, 'index.frame.json'),
      JSON.stringify({ view: { tables: {} } }),
      'utf-8',
    );
    await installFramePacks(
      [
        {
          integrationId: 'missing',
          version: '1.2.3',
          packDir: 'missing',
          integrationName: 'Missing',
          integrationIcon: null,
          pack: { dir: packDir },
        },
      ],
      projectDir,
    );

    expect(
      await installedPackDirs({
        collect: { collector: { binary: {} } },
        integrations: {
          packages: { 'acme-missing': {} },
          installed: { missing: {} },
          remove_orphans: true,
        },
      }),
    ).toEqual(['@clickhouse', '@core', '@noemata', '@opentelemetry', 'missing']);
  });

  it('keeps that pack when remove_orphans is off', async () => {
    standIn.editPath = path.join(projectDir, 'codex-settings.json');
    const packDir = await fsp.mkdtemp(path.join(projectDir, 'pack-'));
    await fsp.writeFile(
      path.join(packDir, 'index.frame.json'),
      JSON.stringify({ view: { tables: {} } }),
      'utf-8',
    );
    await installFramePacks(
      [
        {
          integrationId: 'codex',
          version: '1.2.3',
          packDir: '@codex',
          integrationName: 'Codex',
          integrationIcon: null,
          pack: { dir: packDir },
        },
      ],
      projectDir,
    );

    expect(
      await installedPackDirs({
        collect: { collector: { binary: {} } },
        integrations: { installed: { codex: {} } },
      }),
    ).toEqual(['@clickhouse', '@codex', '@core', '@noemata', '@opentelemetry']);
  });
});

describe('applyIntegrationEdits external writes', () => {
  let projectDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-external-'));
    projectDir = path.join(root, 'project');
    outsideDir = path.join(root, 'home');
    await fsp.mkdir(projectDir, { recursive: true });
    standIn.editPath = path.join(outsideDir, 'settings.json');
    standIn.available = true;
    standIn.source = 'vendored';
    standIn.packageName = PACKAGE;
    standIn.skillsDir = null;
    standIn.probeError = null;
    standIn.notes = [];
    // These tests check external edits and messages, so they skip pack installation.
    vi.mocked(installFramePacks).mockResolvedValue({
      written: [],
      skipped: 0,
      removed: [],
      kept: [],
    });
  });

  afterEach(async () => {
    vi.mocked(installFramePacks).mockReset();
    vi.restoreAllMocks();
    await fsp.rm(path.dirname(projectDir), { recursive: true, force: true });
  });

  /** A project that enables the stand-in integration, with `external_edits` and the trusted packages as given. */
  function projectWith(externalEdits: boolean | undefined, trusted?: string[]): Project {
    return {
      dir: projectDir,
      name: 'test',
      config: {
        collect: { collector: { binary: {} } },
        integrations: {
          installed: { codex: {} },
          ...(externalEdits === undefined ? {} : { external_edits: externalEdits }),
          ...(trusted === undefined
            ? {}
            : { packages: Object.fromEntries(trusted.map((name) => [name, { trusted: true }])) }),
        },
      },
      local: {},
      worktreeName: null,
    };
  }

  /** The single argument of the one matching clack call, if there was one. */
  function messageOf(level: 'warn' | 'info'): string | undefined {
    return (log[level] as Mock).mock.calls.at(0)?.[0];
  }

  it('warns naming each file it changed outside the project', async () => {
    await applyIntegrationEdits(projectWith(undefined), { only: null, skills: false });

    expect(await fsp.readFile(standIn.editPath, 'utf-8')).toBe('{"telemetry":true}\n');
    const warning = messageOf('warn');
    expect(warning).toContain(standIn.editPath);
    expect(warning).toContain('Enable Codex native OTLP telemetry');
    expect(warning).toContain('external_edits');
  });

  it('does not warn on a run that changed nothing outside the project', async () => {
    await fsp.mkdir(outsideDir, { recursive: true });
    await fsp.writeFile(standIn.editPath, '{"telemetry":true}\n', 'utf-8');

    await applyIntegrationEdits(projectWith(undefined), { only: null, skills: false });

    expect(messageOf('warn')).toBeUndefined();
  });

  it('installs and warns when an enabled integration is unavailable', async () => {
    standIn.available = false;

    await applyIntegrationEdits(projectWith(undefined), { only: null, skills: false });

    expect(await fsp.readFile(standIn.editPath, 'utf-8')).toBe('{"telemetry":true}\n');
    expect(messageOf('warn')).toContain('Codex is enabled but was not detected on this host');
    expect(messageOf('warn')).toContain('collector pipelines remain inactive');
    expect(messageOf('info')).toContain('Codex needs Codex: Codex writes the transcripts');
    expect(messageOf('info')).toContain('npm: npm i -g @openai/codex');
  });

  it('treats a probe that throws as unavailable, naming the error', async () => {
    standIn.probeError = 'config unreadable';

    await applyIntegrationEdits(projectWith(undefined), { only: null, skills: false });

    expect(await fsp.readFile(standIn.editPath, 'utf-8')).toBe('{"telemetry":true}\n');
    expect(messageOf('warn')).toContain('(probe failed: config unreadable)');
  });

  it("prints an integration's notes after the install", async () => {
    standIn.notes = ['Restart your terminal so the new environment takes effect.'];

    await applyIntegrationEdits(projectWith(undefined), { only: null, skills: false });

    expect(messageOf('info')).toBe(
      'Codex:\n  Restart your terminal so the new environment takes effect.',
    );
  });

  /**
   * The persisted decline is the whole point: `integration reinstall` and
   * `integration watch` install unattended, so this is what stops the next
   * unattended install from re-applying an edit the user turned down in the
   * wizard.
   */
  it('writes nothing outside the project when external_edits is false', async () => {
    await applyIntegrationEdits(projectWith(false), { only: null, skills: false });

    await expect(fsp.readFile(standIn.editPath, 'utf-8')).rejects.toThrow();
    expect(messageOf('info')).toContain('--no-external-edits');
  });

  /**
   * A package from npm runs code the user did not review; its writes outside
   * the repository wait for the user to list it under `trusted`.
   */
  it("skips a package's edit outside the project until the package is trusted", async () => {
    standIn.source = 'package';

    await applyIntegrationEdits(projectWith(undefined), { only: null, skills: false });

    await expect(fsp.readFile(standIn.editPath, 'utf-8')).rejects.toThrow();
    expect(messageOf('info')).toContain(`integrations.packages["${PACKAGE}"].trusted`);
  });

  it("applies the shipped package's edit outside the project when a project pins an installed copy", async () => {
    standIn.source = 'package';
    standIn.packageName = '@noemata/integrations';

    await applyIntegrationEdits(projectWith(undefined), { only: null, skills: false });

    expect(await fsp.readFile(standIn.editPath, 'utf-8')).toBe('{"telemetry":true}\n');
  });

  it("applies a trusted package's edit outside the project", async () => {
    standIn.source = 'package';

    await applyIntegrationEdits(projectWith(undefined, [PACKAGE]), {
      only: null,
      skills: false,
    });

    expect(await fsp.readFile(standIn.editPath, 'utf-8')).toBe('{"telemetry":true}\n');
  });

  it('lets the CLI flag override a config that allows external edits', async () => {
    await applyIntegrationEdits(projectWith(true), {
      only: null,
      skills: false,
      externalEdits: false,
    });

    await expect(fsp.readFile(standIn.editPath, 'utf-8')).rejects.toThrow();
  });

  /**
   * The boundary is the repository, not the project directory: a monorepo whose
   * Noemata project is a subdirectory still owns everything under its root, and
   * a write there is one `git status` shows and `git checkout` undoes.
   */
  it('applies an edit elsewhere in the repository even with external_edits false', async () => {
    const repoRoot = path.dirname(projectDir);
    vi.spyOn(findGitRootModule, 'findGitRoot').mockResolvedValue(repoRoot);
    standIn.editPath = path.join(repoRoot, '.claude', 'settings.json');

    await applyIntegrationEdits(projectWith(false), { only: null, skills: false });

    expect(await fsp.readFile(standIn.editPath, 'utf-8')).toBe('{"telemetry":true}\n');
    expect(messageOf('warn')).toBeUndefined();
  });

  /**
   * Skills anchor at that same repository root, so they never cross the
   * boundary — `integrations.skills` is their only switch, and a
   * decline about `~/.claude/settings.json` says nothing about wanting them.
   */
  it('installs the agent skills regardless of external_edits', async () => {
    // Nested in a repo, so the skills land above the project: the layout where
    // an external-edits refusal is closest to sweeping them up with it.
    vi.spyOn(findGitRootModule, 'findGitRoot').mockResolvedValue(path.dirname(projectDir));

    await applyIntegrationEdits(projectWith(false), { only: null });

    expect(installSkills).toHaveBeenCalled();
  });

  it("installs an enabled package's skills alongside the shipped ones", async () => {
    vi.spyOn(findGitRootModule, 'findGitRoot').mockResolvedValue(path.dirname(projectDir));
    standIn.skillsDir = path.join(projectDir, 'stand-in-skills');

    await applyIntegrationEdits(projectWith(undefined), { only: null });

    const [sourceDirs] = (installSkills as Mock).mock.calls[0];
    expect(sourceDirs).toContain(standIn.skillsDir);
    expect(sourceDirs.length).toBeGreaterThan(1);
  });

  it('installs none when skills is false', async () => {
    await applyIntegrationEdits(projectWith(undefined), { only: null, skills: false });

    expect(installSkills).not.toHaveBeenCalled();
  });
});

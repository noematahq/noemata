import { mkdirSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as findGitRootModule from '../project/find_git_root.ts';
import * as detectSkillHosts from './skill_hosts/detect_skill_hosts.ts';
import {
  discoverSkills,
  installSkills,
  planSkillsInstall,
  removeSkills,
  toSkillHostFilter,
} from './install_skills.ts';

const SKILL_FRONTMATTER = (name: string): string =>
  `---\nname: ${name}\ndescription: ${name} description.\n---\n\n# ${name}\n`;

async function writeFile(filePath: string, contents: string): Promise<void> {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, contents, 'utf-8');
}

/**
 * Install root the current suite's stubbed destinations are created under.
 * Set by the `installSkills` / `removeSkills` `beforeEach`.
 */
let stubRoot: string | undefined;

/**
 * Pin the host registry to a known set for testing. Skips the real
 * `which` probes (which would otherwise vary by machine) and lets each
 * test declare exactly which destinations should be in scope. `installSkills`
 * writes to every detected destination (creating the dir if missing), so the
 * base dirs created here under {@link stubRoot} are incidental.
 */
function stubDestinations(
  destinations: Array<{ id: string; label: string; dirRelativeToRoot: string }>,
): void {
  vi.spyOn(detectSkillHosts, 'detectSkillHostDestinations').mockResolvedValue(destinations);
  vi.spyOn(detectSkillHosts, 'allKnownSkillHostDestinations').mockReturnValue(destinations);
  if (stubRoot) {
    for (const dest of destinations) {
      mkdirSync(path.join(stubRoot, dest.dirRelativeToRoot.split('/')[0]), { recursive: true });
    }
  }
}

describe('discoverSkills', () => {
  let sourceDir: string;

  beforeEach(async () => {
    sourceDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-skills-src-'));
  });

  afterEach(async () => {
    await fsp.rm(sourceDir, { recursive: true, force: true });
  });

  it('returns empty when the source dir does not exist', async () => {
    await fsp.rm(sourceDir, { recursive: true, force: true });
    expect(await discoverSkills(sourceDir)).toEqual([]);
  });

  it('finds a single flat skill', async () => {
    await writeFile(path.join(sourceDir, 'greet', 'SKILL.md'), SKILL_FRONTMATTER('greet'));

    const skills = await discoverSkills(sourceDir);
    expect(skills).toHaveLength(1);
    expect(skills[0].id).toBe('greet');
    expect(skills[0].files.map((f) => f.relPath)).toEqual(['SKILL.md']);
  });

  it('bundles non-SKILL.md files in the same directory', async () => {
    await writeFile(path.join(sourceDir, 'demo', 'SKILL.md'), SKILL_FRONTMATTER('demo'));
    await writeFile(path.join(sourceDir, 'demo', 'reference.md'), 'ref');
    await writeFile(path.join(sourceDir, 'demo', 'snippets', 'helper.sql'), 'SELECT 1');

    const [skill] = await discoverSkills(sourceDir);
    expect(skill.id).toBe('demo');
    expect(skill.files.map((f) => f.relPath).sort()).toEqual([
      'SKILL.md',
      'reference.md',
      'snippets/helper.sql',
    ]);
  });

  it('rejects skills nested under category directories', async () => {
    await writeFile(
      path.join(sourceDir, 'observability', 'review', 'SKILL.md'),
      SKILL_FRONTMATTER('review'),
    );

    await expect(discoverSkills(sourceDir)).rejects.toThrow(/nested/i);
  });

  it('rejects a skill nested inside another skill', async () => {
    await writeFile(path.join(sourceDir, 'parent', 'SKILL.md'), SKILL_FRONTMATTER('parent'));
    await writeFile(
      path.join(sourceDir, 'parent', 'child', 'SKILL.md'),
      SKILL_FRONTMATTER('child'),
    );

    await expect(discoverSkills(sourceDir)).rejects.toThrow(/nested/i);
  });

  it('rejects a skill name with an underscore', async () => {
    await writeFile(path.join(sourceDir, 'my_skill', 'SKILL.md'), SKILL_FRONTMATTER('my_skill'));

    await expect(discoverSkills(sourceDir)).rejects.toThrow(
      /lowercase letters, numbers, and hyphens/,
    );
  });

  it('rejects a skill name with uppercase or a reserved word', async () => {
    await writeFile(path.join(sourceDir, 'MySkill', 'SKILL.md'), SKILL_FRONTMATTER('MySkill'));
    await expect(discoverSkills(sourceDir)).rejects.toThrow(/lowercase/);

    await fsp.rm(path.join(sourceDir, 'MySkill'), { recursive: true, force: true });
    await writeFile(path.join(sourceDir, 'claude-helper', 'SKILL.md'), SKILL_FRONTMATTER('x'));
    await expect(discoverSkills(sourceDir)).rejects.toThrow(/reserved word "claude"/);
  });

  it('accepts a flat, hyphenated skill name', async () => {
    await writeFile(
      path.join(sourceDir, 'noemata-workspace', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-workspace'),
    );

    const skills = await discoverSkills(sourceDir);
    expect(skills.map((s) => s.id)).toEqual(['noemata-workspace']);
  });

  it('ignores directories without a SKILL.md', async () => {
    // `notes/` has markdown but no marker — must not become a skill.
    await writeFile(path.join(sourceDir, 'notes', 'README.md'), 'just notes');
    await writeFile(path.join(sourceDir, 'real', 'SKILL.md'), SKILL_FRONTMATTER('real'));

    const skills = await discoverSkills(sourceDir);
    expect(skills.map((s) => s.id)).toEqual(['real']);
  });
});

describe('installSkills', () => {
  let workRoot: string;
  let projectDir: string;
  let sourceDir: string;

  beforeEach(async () => {
    workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-skills-'));
    projectDir = path.join(workRoot, 'project');
    await fsp.mkdir(projectDir, { recursive: true });
    sourceDir = path.join(workRoot, 'src-skills');
    await fsp.mkdir(sourceDir, { recursive: true });
    stubRoot = projectDir;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fsp.rm(workRoot, { recursive: true, force: true });
  });

  it('fans out skill files to every detected destination under <noemata-id>/', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
      { id: 'claude_code', label: '.claude/skills/', dirRelativeToRoot: '.claude/skills' },
    ]);
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );

    const result = await installSkills([sourceDir], projectDir);
    expect(result.destinations).toBe(2);
    expect(result.written).toBe(2);
    expect(result.removed).toBe(0);

    const agents = path.join(projectDir, '.agents/skills/noemata-greet/SKILL.md');
    const claude = path.join(projectDir, '.claude/skills/noemata-greet/SKILL.md');
    expect(await fsp.readFile(agents, 'utf-8')).toBe(SKILL_FRONTMATTER('noemata-greet'));
    expect(await fsp.readFile(claude, 'utf-8')).toBe(SKILL_FRONTMATTER('noemata-greet'));
  });

  it('installs several sources into one destination without sweeping each other', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    const otherSource = path.join(workRoot, 'other-skills');
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );
    await writeFile(
      path.join(otherSource, 'noemata-wave', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-wave'),
    );

    const result = await installSkills([sourceDir, otherSource], projectDir);

    expect(result).toMatchObject({ written: 2, removed: 0 });
    expect(
      await fsp.readFile(path.join(projectDir, '.agents/skills/noemata-greet/SKILL.md'), 'utf-8'),
    ).toBe(SKILL_FRONTMATTER('noemata-greet'));
    expect(
      await fsp.readFile(path.join(projectDir, '.agents/skills/noemata-wave/SKILL.md'), 'utf-8'),
    ).toBe(SKILL_FRONTMATTER('noemata-wave'));
  });

  it("installs one source's skills without sweeping the others when stale is 'given'", async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    const otherSource = path.join(workRoot, 'other-skills');
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );
    await writeFile(
      path.join(otherSource, 'noemata-wave', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-wave'),
    );
    await writeFile(path.join(otherSource, 'noemata-wave', 'old.md'), 'old');
    await installSkills([sourceDir, otherSource], projectDir);
    await fsp.rm(path.join(otherSource, 'noemata-wave', 'old.md'));

    const result = await installSkills([otherSource], projectDir, { stale: 'given' });

    expect(result).toMatchObject({ removed: 1 });
    await expect(
      fsp.access(path.join(projectDir, '.agents/skills/noemata-greet/SKILL.md')),
    ).resolves.toBeUndefined();
    await expect(
      fsp.access(path.join(projectDir, '.agents/skills/noemata-wave/old.md')),
    ).rejects.toThrow();
  });

  it('rejects a skill id two sources both ship', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    const otherSource = path.join(workRoot, 'other-skills');
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );
    await writeFile(
      path.join(otherSource, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );

    await expect(installSkills([sourceDir, otherSource], projectDir)).rejects.toThrow(
      'is shipped by both',
    );
  });

  it('rejects a skill whose directory is not noemata- prefixed', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    await writeFile(path.join(sourceDir, 'greet', 'SKILL.md'), SKILL_FRONTMATTER('greet'));

    await expect(installSkills([sourceDir], projectDir)).rejects.toThrow(
      /must start with "noemata-"/,
    );
  });

  it("leaves the user's own (non-prefixed) skills untouched", async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    const userSkill = path.join(projectDir, '.agents/skills/my-skill/SKILL.md');
    await writeFile(userSkill, 'user content');
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );

    await installSkills([sourceDir], projectDir);

    expect(await fsp.readFile(userSkill, 'utf-8')).toBe('user content');
    expect(
      await fsp.readFile(path.join(projectDir, '.agents/skills/noemata-greet/SKILL.md'), 'utf-8'),
    ).toBe(SKILL_FRONTMATTER('noemata-greet'));
  });

  it('migrates a legacy @noemata/ install to the flat layout', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    // An install from a pre-flat version, under the old namespace dir.
    await writeFile(
      path.join(projectDir, '.agents/skills/@noemata/noemata-old/SKILL.md'),
      'old content',
    );
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );

    const result = await installSkills([sourceDir], projectDir);

    expect(result.removed).toBeGreaterThanOrEqual(1);
    await expect(fsp.access(path.join(projectDir, '.agents/skills/@noemata'))).rejects.toThrow();
    expect(
      await fsp.readFile(path.join(projectDir, '.agents/skills/noemata-greet/SKILL.md'), 'utf-8'),
    ).toBe(SKILL_FRONTMATTER('noemata-greet'));
  });

  it('writes the universal .agents and each detected host in an empty project (claude)', async () => {
    // claude detected; no base dir exists on disk yet. Both the universal
    // `.agents/` and the detected `.claude/` are created — `.agents/` is never
    // dropped just because a proprietary host is also present.
    vi.spyOn(detectSkillHosts, 'detectSkillHostDestinations').mockResolvedValue([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
      { id: 'claude_code', label: '.claude/skills/', dirRelativeToRoot: '.claude/skills' },
    ]);
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );

    const result = await installSkills([sourceDir], projectDir);
    expect(result.destinations).toBe(2);
    expect(
      await fsp.readFile(path.join(projectDir, '.agents/skills/noemata-greet/SKILL.md'), 'utf-8'),
    ).toBe(SKILL_FRONTMATTER('noemata-greet'));
    expect(
      await fsp.readFile(path.join(projectDir, '.claude/skills/noemata-greet/SKILL.md'), 'utf-8'),
    ).toBe(SKILL_FRONTMATTER('noemata-greet'));
  });

  it('writes the universal .agents and a detected cursor host in an empty project', async () => {
    vi.spyOn(detectSkillHosts, 'detectSkillHostDestinations').mockResolvedValue([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
      { id: 'cursor', label: '.cursor/skills/', dirRelativeToRoot: '.cursor/skills' },
    ]);
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );

    const result = await installSkills([sourceDir], projectDir);
    expect(result.destinations).toBe(2);
    expect(
      await fsp.readFile(path.join(projectDir, '.agents/skills/noemata-greet/SKILL.md'), 'utf-8'),
    ).toBe(SKILL_FRONTMATTER('noemata-greet'));
    expect(
      await fsp.readFile(path.join(projectDir, '.cursor/skills/noemata-greet/SKILL.md'), 'utf-8'),
    ).toBe(SKILL_FRONTMATTER('noemata-greet'));
  });

  it('installs only to the pinned hosts, forced regardless of detection', async () => {
    // No stub: an explicit host pin bypasses detection entirely, resolving the
    // forced destinations from the real registry — so `.cursor/skills` is written
    // even though cursor isn't probed, and the universal `.agents/` is skipped.
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );

    const result = await installSkills([sourceDir], projectDir, { hosts: ['cursor'] });
    expect(result.destinations).toBe(1);

    expect(
      await fsp.readFile(path.join(projectDir, '.cursor/skills/noemata-greet/SKILL.md'), 'utf-8'),
    ).toBe(SKILL_FRONTMATTER('noemata-greet'));
    await expect(
      fsp.access(path.join(projectDir, '.agents/skills/noemata-greet/SKILL.md')),
    ).rejects.toThrow();
    await expect(
      fsp.access(path.join(projectDir, '.claude/skills/noemata-greet/SKILL.md')),
    ).rejects.toThrow();
  });

  it('skips writes when the on-disk content already matches', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );

    await installSkills([sourceDir], projectDir);
    const installed = path.join(projectDir, '.agents/skills/noemata-greet/SKILL.md');
    const firstMtime = (await fsp.stat(installed)).mtimeMs;

    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await installSkills([sourceDir], projectDir);

    expect(second.written).toBe(0);
    expect(second.skipped).toBe(1);
    expect((await fsp.stat(installed)).mtimeMs).toBe(firstMtime);
  });

  it('overwrites user edits silently (skills are Noemata-managed)', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );
    await installSkills([sourceDir], projectDir);

    const installed = path.join(projectDir, '.agents/skills/noemata-greet/SKILL.md');
    await fsp.writeFile(installed, '---\nuser-edit: true\n---\n', 'utf-8');

    const second = await installSkills([sourceDir], projectDir);
    expect(second.written).toBe(1);
    expect(await fsp.readFile(installed, 'utf-8')).toBe(SKILL_FRONTMATTER('noemata-greet'));
  });

  it('removes files dropped from the upstream pack', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    await writeFile(
      path.join(sourceDir, 'noemata-one', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-one'),
    );
    await writeFile(
      path.join(sourceDir, 'noemata-two', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-two'),
    );
    await installSkills([sourceDir], projectDir);

    await fsp.rm(path.join(sourceDir, 'noemata-two'), { recursive: true });
    const result = await installSkills([sourceDir], projectDir);

    expect(result.removed).toBe(1);
    await expect(
      fsp.access(path.join(projectDir, '.agents/skills/noemata-two/SKILL.md')),
    ).rejects.toThrow();
  });

  it('uses the project dir as the install root when no git root is found', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );

    await installSkills([sourceDir], projectDir);

    // No .git anywhere up the chain (mkdtemp directory), so install
    // lands directly under projectDir, not somewhere above it.
    const installed = path.join(projectDir, '.agents/skills/noemata-greet/SKILL.md');
    expect(await fsp.readFile(installed, 'utf-8')).toBe(SKILL_FRONTMATTER('noemata-greet'));
  });

  it('anchors installs at the resolved git root when present', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    // Make `projectDir` look like it lives inside a git checkout one
    // level up. installSkills should anchor at the git root, not the
    // nested project dir.
    const gitRoot = path.join(workRoot, 'repo');
    const innerProject = path.join(gitRoot, 'workspaces', 'dev');
    await fsp.mkdir(path.join(gitRoot, '.git'), { recursive: true });
    await fsp.mkdir(innerProject, { recursive: true });
    // Skills install only where the agent dir exists — create it at the git
    // root, which is where the install should anchor.
    await fsp.mkdir(path.join(gitRoot, '.agents'), { recursive: true });
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );

    await installSkills([sourceDir], innerProject);

    const installed = path.join(gitRoot, '.agents/skills/noemata-greet/SKILL.md');
    expect(await fsp.readFile(installed, 'utf-8')).toBe(SKILL_FRONTMATTER('noemata-greet'));
    // ...and NOT under the inner project.
    await expect(
      fsp.access(path.join(innerProject, '.agents/skills/noemata-greet/SKILL.md')),
    ).rejects.toThrow();
  });
});

describe('removeSkills', () => {
  let workRoot: string;
  let projectDir: string;
  let sourceDir: string;

  beforeEach(async () => {
    workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-skills-rm-'));
    projectDir = path.join(workRoot, 'project');
    await fsp.mkdir(projectDir, { recursive: true });
    sourceDir = path.join(workRoot, 'src-skills');
    await fsp.mkdir(sourceDir, { recursive: true });
    stubRoot = projectDir;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fsp.rm(workRoot, { recursive: true, force: true });
  });

  it('removes every installed noemata- skill dir across destinations', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
      { id: 'claude_code', label: '.claude/skills/', dirRelativeToRoot: '.claude/skills' },
    ]);
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );
    await installSkills([sourceDir], projectDir);

    const result = await removeSkills(projectDir);
    expect(result.removed).toBe(2);

    await expect(
      fsp.access(path.join(projectDir, '.agents/skills/noemata-greet')),
    ).rejects.toThrow();
    await expect(
      fsp.access(path.join(projectDir, '.claude/skills/noemata-greet')),
    ).rejects.toThrow();
  });

  it("leaves the user's own skills untouched", async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    const userSkill = path.join(projectDir, '.agents/skills/my-skill/SKILL.md');
    await writeFile(userSkill, 'user content');
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );
    await installSkills([sourceDir], projectDir);

    await removeSkills(projectDir);

    expect(await fsp.readFile(userSkill, 'utf-8')).toBe('user content');
    await expect(
      fsp.access(path.join(projectDir, '.agents/skills/noemata-greet')),
    ).rejects.toThrow();
  });

  it('cleans up a legacy @noemata/ install', async () => {
    await writeFile(
      path.join(projectDir, '.agents/skills/@noemata/noemata-old/SKILL.md'),
      'old content',
    );

    const result = await removeSkills(projectDir);
    expect(result.removed).toBeGreaterThanOrEqual(1);
    await expect(fsp.access(path.join(projectDir, '.agents/skills/@noemata'))).rejects.toThrow();
  });

  it('no-ops when nothing is installed', async () => {
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);
    const result = await removeSkills(projectDir);
    expect(result.removed).toBe(0);
  });

  it('cleans up installs at hosts no longer in the registry', async () => {
    // Install under two hosts, then "remove" one of them from the
    // registry to simulate a version upgrade that dropped Cursor
    // support (or renamed the host id).
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
      { id: 'cursor', label: '.cursor/skills/', dirRelativeToRoot: '.cursor/skills' },
    ]);
    await writeFile(
      path.join(sourceDir, 'noemata-greet', 'SKILL.md'),
      SKILL_FRONTMATTER('noemata-greet'),
    );
    await installSkills([sourceDir], projectDir);

    // Simulate registry shrink — cursor host is gone.
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);

    const result = await removeSkills(projectDir);
    expect(result.removed).toBe(2);

    // Both installs gone, including the one no longer in the registry.
    await expect(
      fsp.access(path.join(projectDir, '.agents/skills/noemata-greet')),
    ).rejects.toThrow();
    await expect(
      fsp.access(path.join(projectDir, '.cursor/skills/noemata-greet')),
    ).rejects.toThrow();
  });
});

describe('planSkillsInstall', () => {
  let workRoot: string;
  let projectDir: string;

  beforeEach(async () => {
    workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-skills-plan-'));
    projectDir = path.join(workRoot, 'project');
    await fsp.mkdir(projectDir, { recursive: true });
    stubRoot = workRoot;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    stubRoot = undefined;
    await fsp.rm(workRoot, { recursive: true, force: true });
  });

  // Skills anchor at the repository root — where the agents look — so a project
  // nested inside a repo has them landing above it, shared with every sibling.
  it('anchors at the repo root for a project nested within it', async () => {
    vi.spyOn(findGitRootModule, 'findGitRoot').mockResolvedValue(workRoot);
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);

    const plan = await planSkillsInstall(projectDir, undefined);

    expect(plan.root).toBe(workRoot);
    expect(plan.destinations.map((d) => d.skillsDir)).toEqual([
      path.join(workRoot, '.agents/skills'),
    ]);
  });

  it('falls back to the project directory outside a git tree', async () => {
    vi.spyOn(findGitRootModule, 'findGitRoot').mockResolvedValue(null);
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
    ]);

    const plan = await planSkillsInstall(projectDir, undefined);

    expect(plan).toMatchObject({ root: projectDir });
  });

  // The wizard names these paths when it asks whether to install skills at all,
  // so a pin has to narrow them there exactly as it narrows the install —
  // listing a host the install would skip asks about a write that never happens.
  it('honours a host pin rather than every detected host', async () => {
    vi.spyOn(findGitRootModule, 'findGitRoot').mockResolvedValue(workRoot);
    stubDestinations([
      { id: 'agents', label: '.agents/skills/', dirRelativeToRoot: '.agents/skills' },
      { id: 'claude_code', label: '.claude/skills/', dirRelativeToRoot: '.claude/skills' },
    ]);

    const plan = await planSkillsInstall(projectDir, ['cursor']);

    expect(plan.destinations.map((d) => d.dirRelativeToRoot)).toEqual(['.cursor/skills']);
  });
});

describe('toSkillHostFilter', () => {
  it('maps a selection to the host filter the planner takes', () => {
    expect(toSkillHostFilter(true)).toBeUndefined();
    expect(toSkillHostFilter('claude')).toEqual(['claude']);
    expect(toSkillHostFilter(['claude', 'cursor'])).toEqual(['claude', 'cursor']);
  });
});

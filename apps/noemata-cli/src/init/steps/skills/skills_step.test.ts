import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { confirm, note } from '@clack/prompts';
import type * as ClackPrompts from '@clack/prompts';
import type { ProjectIntegrationsConfig } from '@noemata/project-config/integrations/integrations_config.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type * as InstallSkills from '../../install_skills.ts';

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClackPrompts>()),
  confirm: vi.fn(),
  note: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

vi.mock('../../install_skills.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof InstallSkills>()),
  planSkillsInstall: vi.fn(),
}));

import { planSkillsInstall } from '../../install_skills.ts';
import { runSkillsStep } from './skills_step.ts';

const REPO_ROOT = '/home/alice/repo';
const PROJECT_DIR = '/home/alice/repo/apps/obs';

/** Where the installer says the skills would land for this run. */
function planned(root: string, dirs: string[]): void {
  (planSkillsInstall as Mock).mockResolvedValue({
    root,
    destinations: dirs.map((dir) => ({
      id: dir,
      label: `${dir}/`,
      dirRelativeToRoot: dir,
      skillsDir: `${root}/${dir}`,
    })),
  });
}

function configWith(integrations: ProjectIntegrationsConfig): ProjectConfig {
  return { collect: { collector: { binary: {} } }, integrations };
}

describe('runSkillsStep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    planned(REPO_ROOT, ['.agents/skills', '.claude/skills']);
    (confirm as Mock).mockResolvedValue(true);
  });

  it('names each destination it is asking about', async () => {
    await runSkillsStep(PROJECT_DIR, configWith({ installed: {} }));

    const [body] = (note as Mock).mock.calls[0];
    expect(body).toContain('/home/alice/repo/.agents/skills/noemata-*');
    expect(body).toContain('/home/alice/repo/.claude/skills/noemata-*');
  });

  /**
   * `integration reinstall` and `integration watch` install unattended, so
   * a decline that lived only for this run would be undone by the next
   * unattended install — and this is the only key
   * that governs skills, since they never leave the repository.
   */
  it('persists a decline as skills: false', async () => {
    (confirm as Mock).mockResolvedValue(false);

    const config = await runSkillsStep(PROJECT_DIR, configWith({ installed: {} }));

    expect(config.integrations?.skills).toBe(false);
  });

  it('omits the key when accepted, since installing everywhere is the default', async () => {
    const config = await runSkillsStep(PROJECT_DIR, configWith({ installed: {} }));

    expect(config.integrations).toEqual({ installed: {} });
  });

  it('clears a previously persisted decline when the user now accepts', async () => {
    const config = await runSkillsStep(PROJECT_DIR, configWith({ installed: {}, skills: false }));

    expect(config.integrations?.skills).toBeUndefined();
  });

  /** A pin is a narrower yes, not a no — accepting must not widen it back out. */
  it('keeps a host pin when accepted', async () => {
    const config = await runSkillsStep(
      PROJECT_DIR,
      configWith({ installed: {}, skills: 'cursor' }),
    );

    expect(config.integrations?.skills).toBe('cursor');
  });

  it('seeds the prompt from the persisted answer', async () => {
    await runSkillsStep(PROJECT_DIR, configWith({ installed: {}, skills: false }));

    expect((confirm as Mock).mock.calls[0][0].initialValue).toBe(false);
  });

  /**
   * A declined project still plans against every detected host, because
   * accepting clears the key — the note has to name what a yes would write, not
   * the empty set the current config would.
   */
  it('plans against every host even when currently declined', async () => {
    await runSkillsStep(PROJECT_DIR, configWith({ installed: {}, skills: false }));

    expect(planSkillsInstall).toHaveBeenCalledWith(PROJECT_DIR, undefined);
  });

  it('plans against the pinned hosts when one is set', async () => {
    await runSkillsStep(PROJECT_DIR, configWith({ installed: {}, skills: ['cursor'] }));

    expect(planSkillsInstall).toHaveBeenCalledWith(PROJECT_DIR, ['cursor']);
  });

  /**
   * Running `noemata init` in the repository root makes the skills land in the
   * directory the user pointed at, alongside the frame packs — nothing to
   * warn about, so nothing to ask.
   */
  it('does not ask when the skills land inside the project itself', async () => {
    planned(PROJECT_DIR, ['.agents/skills']);

    const config = await runSkillsStep(PROJECT_DIR, configWith({ installed: {} }));

    expect(confirm).not.toHaveBeenCalled();
    expect(config.integrations?.skills).toBeUndefined();
  });

  it('keeps an unasked project’s persisted decline rather than silently re-enabling it', async () => {
    planned(PROJECT_DIR, ['.agents/skills']);

    const config = await runSkillsStep(PROJECT_DIR, configWith({ installed: {}, skills: false }));

    expect(confirm).not.toHaveBeenCalled();
    expect(config.integrations?.skills).toBe(false);
  });

  it('does not ask when no host would receive them', async () => {
    planned(REPO_ROOT, []);

    await runSkillsStep(PROJECT_DIR, configWith({ installed: {} }));

    expect(confirm).not.toHaveBeenCalled();
  });

  it('preserves the rest of the integrations config', async () => {
    (confirm as Mock).mockResolvedValue(false);

    const config = await runSkillsStep(
      PROJECT_DIR,
      configWith({ installed: { claude_code: {} }, remove_orphans: true, external_edits: false }),
    );

    expect(config.integrations).toEqual({
      installed: { claude_code: {} },
      remove_orphans: true,
      external_edits: false,
      skills: false,
    });
  });
});

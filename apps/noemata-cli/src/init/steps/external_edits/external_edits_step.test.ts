import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type * as ClackPrompts from '@clack/prompts';

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClackPrompts>()),
  confirm: vi.fn(),
  note: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

vi.mock('../../integration_contributions.ts', () => ({
  findExternalFileEdits: vi.fn(),
}));

import { confirm, note } from '@clack/prompts';
import type { ProjectIntegrationsConfig } from '@noemata/project-config/integrations/integrations_config.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type { PendingEdit } from '../../../collect/contribute/apply_file_edits.ts';
import { findExternalFileEdits } from '../../integration_contributions.ts';
import { runExternalEditsStep } from './external_edits_step.ts';

/** One edit reaching past the repository, shaped like Claude Code's global settings patch. */
const SETTINGS_EDIT: PendingEdit = {
  integrationId: 'claude_code',
  integrationName: 'Claude Code',
  packageName: '@noemata/integrations',
  trusted: true,
  edit: {
    path: '/home/alice/.claude/settings.json',
    description: 'Point Claude Code native OTLP telemetry at noemata',
    compute: () => '',
  },
};

/** What the classifier found outside the repository for this run. */
function externalEdits(edits: PendingEdit[]): void {
  (findExternalFileEdits as Mock).mockResolvedValue(edits);
}

const PROJECT_DIR = '/home/alice/repo/project';

function configWith(integrations: ProjectIntegrationsConfig): ProjectConfig {
  return { collect: { collector: { binary: {} } }, integrations };
}

describe('runExternalEditsStep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    externalEdits([SETTINGS_EDIT]);
    (confirm as Mock).mockResolvedValue(true);
  });

  /**
   * The decline has to reach `noemata.json`: `integration reinstall` and
   * `integration watch` install unattended, so an answer that lived only for
   * this run would be undone by the next unattended install.
   */
  it('persists a decline so later unattended installs honour it', async () => {
    (confirm as Mock).mockResolvedValue(false);

    const config = await runExternalEditsStep(
      PROJECT_DIR,
      configWith({ installed: { claude_code: {} } }),
      null,
    );

    expect(config.integrations?.external_edits).toBe(false);
  });

  it('omits the key when allowed, since on is the default', async () => {
    const config = await runExternalEditsStep(
      PROJECT_DIR,
      configWith({ installed: { claude_code: {} } }),
      null,
    );

    expect(config.integrations).toEqual({ installed: { claude_code: {} } });
  });

  it('clears a previously persisted decline when the user now allows it', async () => {
    const config = await runExternalEditsStep(
      PROJECT_DIR,
      configWith({ installed: { claude_code: {} }, external_edits: false }),
      null,
    );

    expect(config.integrations?.external_edits).toBeUndefined();
  });

  it('seeds the prompt from the persisted answer', async () => {
    await runExternalEditsStep(
      PROJECT_DIR,
      configWith({ installed: { claude_code: {} }, external_edits: false }),
      null,
    );

    expect((confirm as Mock).mock.calls[0][0].initialValue).toBe(false);
  });

  it('names every path it is asking about, and what writes it', async () => {
    await runExternalEditsStep(PROJECT_DIR, configWith({ installed: { claude_code: {} } }), null);

    const [body] = (note as Mock).mock.calls[0];
    expect(body).toContain('/home/alice/.claude/settings.json');
    expect(body).toContain('Claude Code: Point Claude Code native OTLP telemetry at noemata');
  });

  /**
   * The question is decided by the paths that would actually be written, so a
   * project whose integrations write nothing past the repository is never asked
   * — and an install would drop nothing either.
   */
  it('does not ask when nothing would be written outside the repository', async () => {
    externalEdits([]);

    const config = await runExternalEditsStep(
      PROJECT_DIR,
      configWith({ installed: { claude_code: {} } }),
      null,
    );

    expect(confirm).not.toHaveBeenCalled();
    expect(config.integrations?.external_edits).toBeUndefined();
  });

  it('keeps an unasked project’s persisted decline rather than silently re-enabling it', async () => {
    externalEdits([]);

    const config = await runExternalEditsStep(
      PROJECT_DIR,
      configWith({ installed: { claude_code: {} }, external_edits: false }),
      null,
    );

    expect(confirm).not.toHaveBeenCalled();
    expect(config.integrations?.external_edits).toBe(false);
  });

  /**
   * The agent skills are `integrations.skills`' business — they install
   * inside the repository, so this answer must leave that key alone in both
   * directions.
   */
  it('preserves the rest of the integrations config, skills included', async () => {
    (confirm as Mock).mockResolvedValue(false);

    const config = await runExternalEditsStep(
      PROJECT_DIR,
      configWith({ installed: { claude_code: {} }, skills: 'cursor', remove_orphans: true }),
      null,
    );

    expect(config.integrations).toEqual({
      installed: { claude_code: {} },
      skills: 'cursor',
      remove_orphans: true,
      external_edits: false,
    });
  });

  describe('a package installed from npm', () => {
    const PACKAGE_EDIT: PendingEdit = {
      integrationId: '@acme/noemata-demo',
      integrationName: 'Demo',
      packageName: '@acme/noemata-demo',
      trusted: false,
      edit: {
        path: '/home/alice/.demo/config.json',
        description: 'Point Demo at noemata',
        compute: () => '',
      },
    };

    it('records agreement as trusted on the package entry', async () => {
      externalEdits([PACKAGE_EDIT]);
      (confirm as Mock).mockResolvedValue(true);

      const config = await runExternalEditsStep(
        PROJECT_DIR,
        configWith({
          packages: { '@acme/noemata-demo': {} },
          installed: { '@acme/noemata-demo': {} },
        }),
        null,
      );

      expect((confirm as Mock).mock.calls.at(0)?.[0].message).toContain('@acme/noemata-demo');
      expect(config.integrations?.packages).toEqual({ '@acme/noemata-demo': { trusted: true } });
      expect(config.integrations?.external_edits).toBeUndefined();
    });

    it('records nothing on a decline, leaving the package untrusted', async () => {
      externalEdits([PACKAGE_EDIT]);
      (confirm as Mock).mockResolvedValue(false);

      const config = await runExternalEditsStep(
        PROJECT_DIR,
        configWith({
          packages: { '@acme/noemata-demo': {} },
          installed: { '@acme/noemata-demo': {} },
        }),
        null,
      );

      expect(config.integrations).toEqual({
        packages: { '@acme/noemata-demo': {} },
        installed: { '@acme/noemata-demo': {} },
      });
    });

    it('is not asked about when every external write is off', async () => {
      externalEdits([SETTINGS_EDIT, PACKAGE_EDIT]);
      (confirm as Mock).mockResolvedValue(false);

      const config = await runExternalEditsStep(
        PROJECT_DIR,
        configWith({ installed: { claude_code: {}, '@acme/noemata-demo': {} } }),
        null,
      );

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(config.integrations?.external_edits).toBe(false);
      expect(config.integrations?.packages).toBeUndefined();
    });
  });
});

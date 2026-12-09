import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type * as ClackPrompts from '@clack/prompts';

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClackPrompts>()),
  multiselect: vi.fn(),
}));

vi.mock('../../../integrations/probe_selectable.ts', () => ({
  probeSelectableIntegrations: vi.fn(),
}));

import { multiselect } from '@clack/prompts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { probeSelectableIntegrations } from '../../../integrations/probe_selectable.ts';
import { stubLoadedIntegration } from '../../../testing/stand_in_integration.ts';
import { runCollectStep } from './collect_step.ts';

/** A selectable integration; the picker reads only `id` and the manifest name. */
const stubIntegration = stubLoadedIntegration;

/** Answer the "which integrations should we install?" multiselect. */
function pick(ids: string[]): void {
  (multiselect as Mock).mockResolvedValue(ids);
}

/** The ids the picker offered. */
function offeredIds(): string[] {
  const [call] = (multiselect as Mock).mock.calls;
  return call[0].options.map((option: { value: string }) => option.value);
}

/**
 * Run the quick-defaults path, which asks only the integrations question — so
 * what lands in `integrations.installed` is exactly this step's doing.
 */
async function runStep(existing: ProjectConfig): Promise<ProjectConfig> {
  return runCollectStep(existing, { useDefaults: true, portOffset: 0 });
}

describe('runCollectStep integrations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (probeSelectableIntegrations as Mock).mockResolvedValue([
      stubIntegration('claude_code'),
      stubIntegration('docker'),
    ]);
  });

  it('never writes the required integrations — absence means "install with defaults"', async () => {
    pick(['docker']);

    const result = await runStep({ collect: { collector: { binary: {} } } });

    expect(result.integrations?.installed).toEqual({ docker: {} });
    expect(offeredIds()).toEqual(['claude_code', 'docker']);
  });

  it('keeps a required integration a project already lists', async () => {
    pick([]);

    const result = await runStep({
      collect: { collector: { binary: {} } },
      integrations: { installed: { noemata: {}, claude_code: {} } },
    });

    expect(result.integrations?.installed).toEqual({ noemata: {} });
  });

  it('keeps a package installed from npm, which the picker never offers', async () => {
    pick(['docker']);

    const result = await runStep({
      collect: { collector: { binary: {} } },
      integrations: {
        packages: { '@acme/noemata-demo': { trusted: true } },
        installed: { '@acme/noemata-demo': { flag: true }, docker: {} },
      },
    });

    expect(result.integrations).toEqual({
      packages: { '@acme/noemata-demo': { trusted: true } },
      installed: { '@acme/noemata-demo': { flag: true }, docker: {} },
    });
  });

  it('drops an integration the user unticks', async () => {
    pick(['docker']);

    const result = await runStep({
      collect: { collector: { binary: {} } },
      integrations: { installed: { claude_code: {}, docker: {} } },
    });

    expect(result.integrations?.installed).toEqual({ docker: {} });
  });

  /**
   * The picker decides membership, not settings: an entry is where
   * `redact_content` and the hook mode live, and losing them would quietly
   * re-enable content capture on the next config write.
   */
  it('keeps the settings of an integration that stays selected', async () => {
    pick(['claude_code', 'docker']);

    const result = await runStep({
      collect: { collector: { binary: {} } },
      integrations: {
        installed: {
          claude_code: { redact_content: true, hooks: { validate_frames_on_edit: 'none' } },
        },
      },
    });

    expect(result.integrations?.installed).toEqual({
      claude_code: { redact_content: true, hooks: { validate_frames_on_edit: 'none' } },
      docker: {},
    });
  });

  it('preserves integration settings the wizard does not ask about', async () => {
    pick(['docker']);

    const result = await runStep({
      collect: { collector: { binary: {} } },
      integrations: {
        installed: { docker: {} },
        skills: false,
        remove_orphans: true,
        external_edits: false,
      },
    });

    expect(result.integrations).toEqual({
      installed: { docker: {} },
      skills: false,
      remove_orphans: true,
      external_edits: false,
    });
  });
});

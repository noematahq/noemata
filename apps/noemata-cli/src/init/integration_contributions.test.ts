import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileEdit, IntegrationDefinition } from '@noemata/integration-sdk';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type * as LoadIntegrations from '../integrations/load_integrations.ts';
import { withStandInDefinition } from '../testing/stand_in_integration.ts';

/** Where the stand-in integrations below aim their edits. */
const edits = vi.hoisted(() => ({ hostmetrics: '', codex: '', codexAvailable: true }));

// `codex` requires `hostmetrics`; direct `codex` installation
// exercises both dependency resolution and edit classification.
vi.mock('../integrations/load_integrations.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof LoadIntegrations>();
  const standIn = (
    name: string,
    editPath: () => string,
    available: () => boolean = () => true,
  ): IntegrationDefinition => ({
    probe: async () => ({ available: available(), meta: {} }),
    contribute: () => ({
      fileEdits: [
        { path: editPath(), description: `Point ${name} at noemata`, compute: () => null },
      ] satisfies FileEdit[],
    }),
  });
  return {
    ...actual,
    loadProjectIntegrations: async (projectDir: string, installedIds: readonly string[]) => {
      const loaded = await actual.loadProjectIntegrations(projectDir, installedIds);
      return {
        ...loaded,
        integrations: withStandInDefinition(
          withStandInDefinition(
            loaded.integrations,
            'hostmetrics',
            standIn('Host metrics', () => edits.hostmetrics),
          ),
          'codex',
          standIn(
            'Codex',
            () => edits.codex,
            () => edits.codexAvailable,
          ),
        ),
      };
    },
  };
});

import { findExternalFileEdits } from './integration_contributions.ts';

describe('findExternalFileEdits', () => {
  const projectDir = '/home/alice/project';

  // `codex` requires `hostmetrics`; its stand-in edit stays inside the project
  // unless a test moves it out.
  beforeEach(() => {
    edits.hostmetrics = path.join(projectDir, '.hostmetrics', 'config.yml');
  });

  function config(installed: Record<string, {}>): ProjectConfig {
    return { collect: { collector: { binary: {} } }, integrations: { installed } };
  }

  /** The `<name>: <description>` pairs the consent prompt would list. */
  async function askedAbout(installed: Record<string, {}>): Promise<string[]> {
    const external = await findExternalFileEdits(projectDir, config(installed), null);
    return external.map((p) => `${p.integrationName}: ${p.edit.path}`);
  }

  it('reports an edit that lands outside the project', async () => {
    edits.codex = '/home/alice/.codex/config.toml';
    edits.codexAvailable = true;

    expect(await askedAbout({ codex: {} })).toEqual(['Codex: /home/alice/.codex/config.toml']);
  });

  it('reports the edit of an enabled integration that is unavailable', async () => {
    edits.codex = '/home/alice/.codex/config.toml';
    edits.codexAvailable = false;

    expect(await askedAbout({ codex: {} })).toEqual(['Codex: /home/alice/.codex/config.toml']);
  });

  it('ignores an edit that lands inside the project — the install would not drop it either', async () => {
    edits.codex = path.join(projectDir, '.codex', 'config.toml');

    expect(await askedAbout({ codex: {} })).toEqual([]);
  });

  /**
   * The consent question and the write must be decided from the same set. An
   * integration reached only through another's `requires` never appears in
   * `installed`, but the install still applies its edits.
   */
  it('counts an integration reached through requires', async () => {
    edits.hostmetrics = '/home/alice/.hostmetrics/config.yml';
    edits.codex = path.join(projectDir, '.codex', 'config.toml');

    expect(await askedAbout({ codex: {} })).toEqual([
      'Host Metrics: /home/alice/.hostmetrics/config.yml',
    ]);
  });

  it('reports nothing for a project with no collector to point at', async () => {
    edits.codex = '/home/alice/.codex/config.toml';

    const external = await findExternalFileEdits(
      projectDir,
      {
        integrations: { installed: { codex: {} } },
      },
      null,
    );

    expect(external).toEqual([]);
  });
});

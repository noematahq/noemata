import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deploymentSettingsFile } from '@noemata/cwd/deployment/settings';
import { serializeDiagnosticsById } from '@noemata/frames/shared/testing/serialize_diagnostics.ts';
import { TEST_VIEW_DIALECT } from '@noemata/frames/shared/testing/test_view_dialect.ts';
import { openCheckoutFrameStore } from '../project/checkout_frame_store.ts';
import { projectSettingsOf } from '../project/deployment/project_deployment_settings.ts';
import { loadIntegrations, loadProjectIntegrations } from '../integrations/load_integrations.ts';
import type { LoadedIntegration } from '../integrations/loaded_integration.ts';
import { corePackEntries } from './core_pack.ts';
import { installFramePacks, type FramePackInstallEntry } from './install_frame_packs.ts';
import { syncPackFiles } from './sync_pack_files.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

/** The integration packages this repository publishes rather than ships with the CLI. */
const PUBLISHED_PACKAGES = ['@noemata/integration-docker'];

/**
 * Link the published packages into the temp project's `node_modules`, so the
 * loader resolves them the way it resolves a package a user installed.
 */
async function linkPublishedPackages(projectDir: string): Promise<void> {
  await Promise.all(
    PUBLISHED_PACKAGES.map(async (packageName) => {
      const target = path.join(projectDir, 'node_modules', packageName);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.symlink(
        path.dirname(fileURLToPath(import.meta.resolve(`${packageName}/package.json`))),
        target,
        'dir',
      );
    }),
  );
}

/**
 * Guards the integrity of the frames every shipped integration ships: install
 * all their frame packs into one workspace, then run the same offline
 * validation `noemata validate` does and assert every frame passes. Catches
 * schema regressions, broken cross-file refs, and views that no longer compile
 * before they reach a user's repo.
 */
describe('active integration frame packs', () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-active-frames-'));
  });

  afterEach(async () => {
    await fsp.rm(projectDir, { recursive: true, force: true });
  });

  /**
   * Install {@link integrations}' frame packs into the temp project and run the
   * same offline validation `noemata validate` does.
   */
  async function installAndValidate(integrations: LoadedIntegration[]) {
    const packs: FramePackInstallEntry[] = integrations.flatMap((integration) =>
      integration.framesDir === null
        ? []
        : [
            {
              integrationId: integration.id,
              version: '1.2.3',
              packDir: integration.packDir,
              integrationName: integration.manifest.name,
              integrationIcon: integration.manifest.icon,
              pack: { dir: integration.framesDir, overlays: integration.frameOverlays },
            },
          ],
    );

    // Sanity check: if this drops to zero the assertions below would pass
    // vacuously, so fail loudly instead.
    expect(packs.length).toBeGreaterThan(0);

    await installFramePacks([...corePackEntries(), ...packs], projectDir);
    // Publish the manifests with hashes computed from the installed files.
    await syncPackFiles(projectDir);

    const store = await openCheckoutFrameStore(
      {
        dir: projectDir,
        signal: lifetime.signal,
        files: [deploymentSettingsFile(projectSettingsOf({}, []))],
      },
      { dialect: TEST_VIEW_DIALECT, credentials: null, planner: null },
    );
    return store.validateAll();
  }

  it('installs every shipped and published integration and all frames validate', async () => {
    await linkPublishedPackages(projectDir);
    const { integrations, problems } = await loadProjectIntegrations(
      projectDir,
      PUBLISHED_PACKAGES,
    );
    expect(problems).toEqual([]);
    const { ok, diagnostics } = await installAndValidate(integrations);

    expect(serializeDiagnosticsById(diagnostics.errors)).toEqual({});
    expect(ok).toBe(true);

    // Shipped packs use semantic aliases distinct from physical table names,
    // so the sibling-CTE capture pair — and its
    // `view_alias_captures_physical_table` warning — must never appear in a
    // pack view. (The warning itself stays: it guards user-authored views.)
    const captureWarnings = serializeDiagnosticsById(
      diagnostics.warnings.filter(({ message }) =>
        message.includes('which is itself a scoped view alias here'),
      ),
    );
    expect(captureWarnings).toEqual({});
  });

  it('the required packs alone are self-contained', async () => {
    // What a project that enables nothing gets. The required set has to close
    // over its own references — `@noemata` frames import `@opentelemetry/views/*`
    // and its templates pull in `@opentelemetry/badges.templates.json`, so
    // shipping one without the other leaves dangling refs in a fresh workspace.
    const { ok, diagnostics } = await installAndValidate(
      (await loadIntegrations()).filter((integration) => integration.manifest.required),
    );

    expect(serializeDiagnosticsById(diagnostics.errors)).toEqual({});
    expect(ok).toBe(true);
  });
});

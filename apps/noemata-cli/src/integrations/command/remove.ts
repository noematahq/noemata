import * as clack from '@clack/prompts';
import omit from 'lodash-es/omit.js';
import type { Project } from '@noemata/project-config/project_config.ts';
import { updateProject } from '../../project/project_files.ts';
import { loadProjectIntegrations } from '../load_integrations.ts';
import { detectPackageManager, type PackageManager, uninstallPackage } from './package_manager.ts';
import { packageNameOf } from './spec.ts';

/** How `remove` uninstalls a package; injectable so tests need no package manager. */
export interface RemoveIntegrationOptions {
  uninstall?: (manager: PackageManager, projectDir: string, name: string) => Promise<void>;
}

/**
 * Disable an integration or drop a package. An id is removed from
 * `integrations.installed`. A package listed under `integrations.packages` is
 * uninstalled with the project's package manager and removed from there,
 * together with every id it provided under `installed` when it still loads. Pack files stay under
 * `@frames/` until an integration install runs with `remove_orphans` on. Returns the project
 * with the updated config, written to `noemata.json`.
 */
export async function removeIntegration(
  project: Project,
  spec: string,
  options: RemoveIntegrationOptions = {},
): Promise<Project> {
  const uninstall = options.uninstall ?? uninstallPackage;
  const id = packageNameOf(spec);
  const integrations = project.config.integrations ?? {};
  const installed = integrations.installed ?? {};
  const isPackage = id in (integrations.packages ?? {});

  if (!(id in installed) && !isPackage) {
    clack.log.info(`${id} is not enabled for ${project.name}.`);
    return project;
  }
  const droppedIds = [id];
  if (isPackage) {
    // Read what the package provides before it is gone. The ids of a package
    // that does not load are unknown, so its entries under `installed` stay.
    const [{ integrations: loaded }, manager] = await Promise.all([
      loadProjectIntegrations(project.dir, [id]),
      detectPackageManager(project.dir),
    ]);
    droppedIds.push(
      ...loaded
        .filter((integration) => integration.packageName === id)
        .map((integration) => integration.id),
    );
    clack.log.step(`Removing ${id} with ${manager}`);
    await uninstall(manager, project.dir, id);
  }
  const packages = omit(integrations.packages ?? {}, id);
  const next: Project = {
    ...project,
    config: {
      ...project.config,
      integrations: {
        ...omit(integrations, 'packages'),
        ...(Object.keys(packages).length > 0 ? { packages } : {}),
        installed: omit(installed, droppedIds),
      },
    },
  };
  await updateProject(next);
  clack.log.success(`Disabled ${id} for ${project.name}.`);
  return next;
}

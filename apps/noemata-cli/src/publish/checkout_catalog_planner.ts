import {
  batchedCatalogPlanner,
  previewRequestOf,
  type CatalogPlanner,
} from '@noemata/frames/shared/catalog/catalog_planner.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { previewOnCheckout } from './preview_command.ts';

/**
 * Compares the objects in the checkout of `project` with publication previews
 * without validation, one preview for the plans of one filter that are
 * requested together. Each preview opens the project's deployment.
 */
export function checkoutCatalogPlanner(project: Project, logger: Logger): CatalogPlanner {
  return batchedCatalogPlanner((kinds, filter, signal) =>
    previewOnCheckout(project, logger, previewRequestOf(filter, kinds), signal),
  );
}

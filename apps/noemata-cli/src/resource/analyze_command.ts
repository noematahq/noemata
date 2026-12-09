import { withHash } from '@noemata/cwd/file_system';
import type { ResourceAnalyzeResult } from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import {
  analyzeResources,
  type ResourceAnalyzeContext,
  type ResourceAnalyzeHost,
} from '@noemata/frames/shared/commands/resource_analyze_command.ts';
import {
  engineQueryRunner,
  fetchAnalyzeInputs,
} from '@noemata/frames/shared/commands/resource_analyze_inputs.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { CLICommandHost } from '../commands/registered_commands.ts';
import { createProjectCredentialClient } from '../commands/project_credential_client.ts';
import { openCheckoutFrameStore } from '../project/checkout_frame_store.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { projectSQLDriver } from '../project/db/project_resource_checks.ts';
import { withProjectDBEngine } from '../project/db/with_project_db_engine.ts';
import { checkoutCatalogPlanner } from '../publish/checkout_catalog_planner.ts';

/**
 * Runs `resource analyze` on the checkout of `project`. The command's stores
 * read the checkout with the `.overrides` files on disk, and those it opens
 * for the analysis add its injected overrides and files. The levels compile
 * with the project's SQL driver for its deployment. Without demands and
 * executions in the arguments, the command reads them from the project's
 * database as the current user.
 */
export function analyzeOnCheckout(
  project: Project,
  host: Pick<CLICommandHost, 'frameStore' | 'resources' | 'logger'>,
  context: Omit<ResourceAnalyzeContext, 'host'>,
): Promise<ResourceAnalyzeResult> {
  const { logger, resources } = host;
  const { signal } = context;
  return withProjectDB({ project, logger }, async (db) => {
    const analysis: ResourceAnalyzeHost = {
      frameStore: () => host.frameStore(),
      openStore: async ({ injected, files }) => {
        const store = await openCheckoutFrameStore(
          {
            dir: project.dir,
            signal,
            files: files.map(({ path, text }) => withHash({ path, contents: { string: text } })),
          },
          {
            dialect: projectSQLDriver(project).viewDialect,
            overlays: { overrides: true, injected },
            credentials: createProjectCredentialClient(project, logger, resources),
            planner: checkoutCatalogPlanner(project, logger),
          },
        );
        resources.adopt(store, (opened) => opened.dispose());
        return store;
      },
      driver: () => Promise.resolve(db.compilerDriver()),
      inputs: async (windowMs, inputSignal) => {
        const store = await host.frameStore();
        return withProjectDBEngine({ db }, (engine) =>
          fetchAnalyzeInputs(engineQueryRunner(engine, store), windowMs, Date.now(), inputSignal),
        );
      },
    };
    return analyzeResources({ ...context, host: analysis });
  });
}

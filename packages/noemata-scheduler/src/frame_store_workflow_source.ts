import type { FrameStore, FrameStoreOptions } from '@noemata/frames/shared/store/frame_store.ts';
import type { WorkflowSelection } from '@noemata/app-config/config/app/workflows_config.ts';
import { ALL_CATALOG_FILES } from '@noemata/frames/shared/catalog/catalog_filter.ts';
import { UnsupportedSchemaVersionError } from '@noemata/cwd/deployment/errors';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import {
  runtimeHostLeases,
  type WorkflowSchedulerSource,
  type WorkflowSourceListing,
} from '@noemata/workflows/server/scheduler/workflow_scheduler.ts';
import { WorkflowSourceUnavailableError } from '@noemata/workflows/server/scheduler/workflow_scheduler_errors.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import {
  isLocalWorkflowRef,
  localWorkflowRef,
  workflowFilePath,
  workflowName,
} from '@noemata/frames/shared/workflows/workflow_ref.ts';

/** What a scheduler of one selection reads its definitions from. */
export interface SelectedDefinitions {
  /** The part of the instance identity's draft over the published revision. */
  draft: 'local' | 'none';
  /**
   * The store options of the selection; the scheduler adds its database
   * engine's dialect and its credential status reader. The store reads no
   * draft, so workflow rows carry no plan.
   */
  store: Omit<FrameStoreOptions, 'dialect' | 'credentials'>;
}

/**
 * `non_local` reads the published revision alone, without schema validation,
 * because publication validated its files. `local` and `all` read the instance
 * identity's local files over it, which are never published, so the store
 * validates them. The store lists each local workflow under a ref scoped to
 * `instanceId`, so its state and leases never alias a shared workflow.
 */
export function selectedDefinitions(
  selection: WorkflowSelection,
  instanceId: string,
): SelectedDefinitions {
  return selection === 'non_local'
    ? { draft: 'none', store: { local: false, planner: null, schemaValidation: false } }
    : { draft: 'local', store: { instanceId, planner: null } };
}

/**
 * Lists workflows included by the selection and logs errors for files the store
 * attempts to load. For the `local` selection, the source requests local files only.
 * `validate` checks local files because publication validates shared files.
 * The scheduler leases its instances from `host`, the runtime host over `store`.
 *
 * A listing reports a missing shared workflow as deleted when a publication
 * recorded its deletion, because a shared workflow can also be missing after a
 * selection change. It reports a missing local workflow of this installation as
 * deleted when the workflow has state and its file loaded without errors,
 * because local workflows are never published.
 */
export function frameStoreWorkflowSource(
  store: FrameStore,
  host: WorkflowRuntimeHost,
  options: {
    selection: WorkflowSelection;
    /** The installation's id, which scopes local workflow refs; `null` when local workflows are not listed. */
    instanceId: string | null;
    logger: Logger;
  },
): WorkflowSchedulerSource {
  const { selection, logger } = options;
  const localPrefix =
    options.instanceId === null ? null : localWorkflowRef('@frames/', options.instanceId);
  return {
    listWorkflows: async () => {
      const { entries, errors } = await store.listWorkflows(
        ALL_CATALOG_FILES,
        selection === 'local' ? 'local' : 'all',
      );
      for (const [path, pathErrors] of errors) {
        for (const error of pathErrors) {
          logger.warn(error, `Workflow definitions at "${path}" could not be loaded`);
        }
      }
      return {
        workflows: entries.map((entry) => ({
          ref: entry.ref,
          path: entry.path,
          resolved: entry.resolved,
        })),
        deleted: ({ workflowRef, deleted, state }) => {
          if (localPrefix !== null && workflowRef.startsWith(localPrefix)) {
            const path = workflowFilePath(`@frames/${workflowRef.slice(localPrefix.length)}`);
            return selection === 'non_local' || state === null || errors.has(path)
              ? null
              : workflowName(workflowRef);
          }
          return selection === 'local' || isLocalWorkflowRef(workflowRef)
            ? null
            : (deleted?.title ?? null);
        },
      };
    },
    validate: async (path) =>
      isLocalPath(path)
        ? (await store.validateWorkflowFile(path, { purpose: 'execution' })).map(
            (error) => error.message,
          )
        : [],
    ...runtimeHostLeases(host),
  };
}

/** Converts an unsupported deployment schema version into a scheduler pause; other errors fail the tick. */
export function listServedWorkflows(
  list: () => Promise<WorkflowSourceListing>,
): () => Promise<WorkflowSourceListing> {
  return async () => {
    try {
      return await list();
    } catch (error) {
      if (UnsupportedSchemaVersionError.is(error)) {
        throw new WorkflowSourceUnavailableError(error.message, { cause: error });
      }
      throw error;
    }
  };
}

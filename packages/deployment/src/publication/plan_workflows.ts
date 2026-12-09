import isEqual from 'lodash-es/isEqual.js';
import type { PublicationPlan } from '@noemata/cwd/deployment/publication';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { FileContentCache } from '@noemata/cwd/layered/content_cache';
import { PlannedDeploymentLayer } from '@noemata/cwd/file_layer/planned_deployment';
import { DeploymentLayer } from '@noemata/cwd/file_layer/deployment';
import type { WorkflowEntry, WorkflowListing } from '@noemata/frames/shared/store/frame_store.ts';
import { openLayeredFrameStore } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import type { CatalogFilter } from '@noemata/frames/shared/catalog/catalog_filter.ts';
import type {
  PublicationAlertRetirement,
  PublicationWorkflowChange,
  PublicationWorkflowPlan,
} from '@noemata/specs/api/deployment/publication_plans.ts';
import { workflowVersion } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import {
  firingAlertCounts,
  type FiringAlertCount,
} from '@noemata/workflows/server/store/firing_alert_counts.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { WorkflowStore } from '@noemata/workflows/server/store/workflow_store.ts';

/**
 * Compares resolved workflows in the proposed revision with those in the served
 * revision, for the files that `filter` selects. Resolves the served revision
 * without schema validation because it may predate the current schema. With
 * `workflowStore`, each change that retires alerts reports the firing
 * instances in the workflow's carried state. Both revisions read their
 * contents through `contents`, so a file they share is read once.
 */
export async function planWorkflows(
  planned: PublicationPlan,
  history: DeploymentHistory,
  resources: ResourceChecks,
  credentials: CredentialClient | null,
  workflowStore: WorkflowStore | null,
  filter: CatalogFilter,
  contents: FileContentCache,
  signal: AbortSignal,
): Promise<PublicationWorkflowPlan> {
  const [before, after] = await Promise.all([
    openLayeredFrameStore(
      [new DeploymentLayer({ history, revision: { pinned: { id: planned.served.id } } })],
      {
        dialect: resources.dialect,
        resources,
        local: false,
        schemaValidation: false,
        credentials,
        planner: null,
      },
      contents,
      signal,
    ).then((store) => store.listWorkflows(filter)),
    openLayeredFrameStore(
      [new PlannedDeploymentLayer(planned.plan, history)],
      { dialect: resources.dialect, resources, local: false, credentials, planner: null },
      contents,
      signal,
    ).then((store) => store.listWorkflows(filter)),
  ]);
  signal.throwIfAborted();
  const issues: PublicationWorkflowPlan['issues'] = [
    ...[...before.errors].flatMap(([path, errors]) =>
      errors.map((error) => ({ revision: 'served' as const, path, message: error.message })),
    ),
    ...[...after.errors].flatMap(([path, errors]) =>
      errors.map((error) => ({ revision: 'proposed' as const, path, message: error.message })),
    ),
  ].sort((a, b) => a.revision.localeCompare(b.revision) || a.path.localeCompare(b.path));
  if (issues.length > 0) {
    return { changes: [], issues };
  }
  const changes = definitionChanges(before, after);
  const counts =
    workflowStore === null
      ? new Map<string, FiringAlertCount>()
      : await firingAlertCounts(
          workflowStore,
          changes.flatMap(({ change, reason }) => (reason === null ? [] : [change.ref])),
        );
  signal.throwIfAborted();
  return {
    changes: changes.map(({ change, reason }) => {
      const count = counts.get(change.ref);
      return {
        ...change,
        retires:
          reason !== null && count !== undefined && count.firing + count.left_open > 0
            ? { reason, ...count }
            : null,
      };
    }),
    issues: [],
  };
}

/** A workflow change, and the reason the scheduler retires its open alerts or `null`. */
interface PlannedChange {
  change: Omit<PublicationWorkflowChange, 'retires'>;
  reason: PublicationAlertRetirement['reason'] | null;
}

/**
 * Returns workflows with added, deleted, or changed resolved definitions,
 * sorted by ref, with each workflow's scheduling eligibility change.
 * Definitions compare by value: an overrides file rebuilds its entries in a
 * fixed key order, which is not a change.
 */
function definitionChanges(before: WorkflowListing, after: WorkflowListing): PlannedChange[] {
  const served = new Map(before.entries.map((entry) => [entry.ref, entry]));
  const proposed = new Map(after.entries.map((entry) => [entry.ref, entry]));
  const changes: PlannedChange[] = [];
  for (const [ref, entry] of proposed) {
    const previous = served.get(ref);
    if (previous === undefined) {
      changes.push({ change: changeOf(entry, 'added', false, scheduled(entry)), reason: null });
    } else if (!isEqual(previous.resolved.definition, entry.resolved.definition)) {
      changes.push({
        change: changeOf(entry, 'modified', scheduled(previous), scheduled(entry)),
        reason: retireReason(previous, entry),
      });
    }
  }
  for (const [ref, entry] of served) {
    if (!proposed.has(ref)) {
      changes.push({
        change: changeOf(entry, 'deleted', scheduled(entry), false),
        reason: 'deleted',
      });
    }
  }
  return changes.sort((a, b) => a.change.ref.localeCompare(b.change.ref));
}

/** Why the scheduler retires a modified workflow's open alerts, or `null` when it keeps them. */
function retireReason(
  previous: WorkflowEntry,
  entry: WorkflowEntry,
): PublicationAlertRetirement['reason'] | null {
  if (scheduled(previous) && !scheduled(entry)) {
    return 'disabled';
  }
  return workflowVersion(previous.resolved.definition) ===
    workflowVersion(entry.resolved.definition)
    ? null
    : 'version';
}

function changeOf(
  { ref, path, name, resolved }: WorkflowEntry,
  kind: PublicationWorkflowChange['kind'],
  wasScheduled: boolean,
  isScheduled: boolean,
): Omit<PublicationWorkflowChange, 'retires'> {
  return {
    ref,
    path,
    name,
    title: resolved.definition.title,
    kind,
    scheduling: wasScheduled === isScheduled ? null : isScheduled ? 'enabled' : 'disabled',
  };
}

/** Returns whether the workflow definition makes the workflow eligible for scheduling. */
function scheduled({ resolved }: WorkflowEntry): boolean {
  return resolved.definition.enabled && resolved.definition.schedule !== false;
}

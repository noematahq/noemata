import { Table } from '@noemata/table/table.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { WorkflowEntry } from '../../../../workflows/workflow_entry.ts';
import type { FileFrame } from '../../../../store/file_frame.ts';
import { encodeFrameId } from '../../../../store/frame_id.ts';
import { catalogFileMatcher } from '../../../../catalog/catalog_filter.ts';
import type { WorkspaceCatalogs } from '../../../../catalog/workspace_catalogs.ts';
import { workspaceCatalogs } from '../../../../testing/workspace_catalogs.ts';
import { WorkflowNode } from '../../../../workflows/workflow_node.ts';
import { TEST_NODE_HOST } from '../../../../testing/test_node_host.ts';
import { WORKFLOW_RUN_COLUMNS } from './workflows_rows.ts';

/** A host whose route is the frame's own route, as a frame hosts the files at its ID. */
function frameHost(frameDocumentId: string): FileFrame {
  return {
    frameDocumentId,
    routeId: frameDocumentId,
    matchedPath: frameDocumentId,
    frameId: encodeFrameId(frameDocumentId),
  };
}

/**
 * A listing entry for tests and stories, with the ref derived from its path
 * and name, hosted by the frame `frameDocumentId`.
 */
export function workflowEntry(
  path: string,
  name: string,
  frameDocumentId: string | null,
  definition: WorkflowDefinition,
): WorkflowEntry {
  return {
    ref: `${path}#${name}`,
    name,
    path,
    local: false,
    fileFrame: frameDocumentId === null ? null : frameHost(frameDocumentId),
    resolved: WorkflowNode.of(
      definition,
      {
        ref: '@frames/test.workflows.json#test',
        contextDocuments: [],
      },
      TEST_NODE_HOST,
    ),
  };
}

/** Catalogs that list `entries`, applying each filter the way the frame store does. */
export function workflowCatalogs(entries: readonly WorkflowEntry[]): WorkspaceCatalogs {
  return workspaceCatalogs({
    listWorkflows: async (filter) => {
      const matches = catalogFileMatcher(filter);
      return {
        entries: entries.filter((entry) => matches(entry.path, () => entry.fileFrame ?? null)),
        errors: new Map(),
      };
    },
  });
}

/** One `workflow_runs` aggregate row per workflow, as the deferred query answers. */
export interface WorkflowRunsRow {
  WorkflowRef: string;
  RunCount: number;
  FailureCount: number;
  LastRunAt: Date;
  LastOutcome: 'completed' | 'failed' | 'aborted';
  LastError: string | null;
  LastRunDurationMs: number;
  LastPhaseMs: number | null;
  RunDurationP95: number;
}

/** The deferred query's result table, in the run view's column order. */
export function workflowRunsTable(rows: readonly WorkflowRunsRow[]): Table {
  return Table.fromDocuments(
    rows.map((row) => Object.fromEntries(WORKFLOW_RUN_COLUMNS.map((name) => [name, row[name]]))),
  );
}

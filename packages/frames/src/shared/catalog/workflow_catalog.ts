import { bool, float64, utf8 } from '@uwdata/flechette';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { WorkflowCalendar } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import { parseWorkflowDuration } from '@noemata/frames-schema/workflows/workflow_duration.ts';
import type {
  CatalogRowOf,
  WorkflowCatalogFields,
  WorkflowCatalogRow,
} from '@noemata/frames-schema/catalog/catalog_rows.ts';
import { EncodedJson } from '@noemata/table/encoded_json.ts';
import type { DetectionKind } from '../workflows/detection/detection_runtime_settings.ts';
import { detectionEntry } from '../workflows/detection/detection_runtime_settings.ts';
import {
  resolveObservedRoute,
  resolvedDetectionBase,
} from '../workflows/detection/observed_route.ts';
import { workflowGuideBlock } from '../workflows/workflow_guide_block.ts';
import type { WorkflowNode } from '../workflows/workflow_node.ts';
import type { WorkflowEntry } from '../workflows/workflow_entry.ts';
import {
  CATALOG_ROW_COLUMNS,
  catalogFileFields,
  catalogErrors,
  catalogPlan,
  rowsWithErrors,
  type CatalogKind,
} from './catalog_kind.ts';
import type { CatalogChanges } from './catalog_planner.ts';
import type { WorkspaceCatalogs } from './workspace_catalogs.ts';

/**
 * A workflow row whose definition and guide block carry their JSON text, which
 * the listing serializes once for the row.
 */
export type WorkflowListingRow = CatalogRowOf<
  WorkflowCatalogFields<EncodedJson<WorkflowDefinition>, EncodedJson<AbstractBlock>>
>;

/** Workflows in `*.workflows.json` files. */
export const WORKFLOW_CATALOG: CatalogKind<WorkflowListingRow> = {
  expression: '@expr/from_workflows',
  async list(catalogs, filter, signal, options) {
    const [{ entries, errors }, plan] = await Promise.all([
      catalogs.listWorkflows(filter),
      catalogPlan(catalogs, 'workflows', filter, signal, options),
    ]);
    return rowsWithErrors(
      catalogs,
      entries.map((entry) => workflowCatalogRow(entry, plan.changes, catalogs)),
      catalogErrors(errors),
      plan.errors,
      (fields, error) => ({
        ...fields,
        Enabled: null,
        Change: null,
        Title: null,
        Description: null,
        GuideBlock: null,
        Kind: null,
        Detection: null,
        ObservedRoute: null,
        Stateful: null,
        Scheduled: null,
        Schedule: null,
        IntervalMs: null,
        Definition: null,
        Error: error,
      }),
    );
  },
  columns: {
    ...CATALOG_ROW_COLUMNS,
    Title: utf8(),
    Description: utf8(),
    GuideBlock: 'json',
    Kind: utf8(),
    Detection: bool(),
    ObservedRoute: utf8(),
    Stateful: bool(),
    Scheduled: bool(),
    Schedule: utf8(),
    IntervalMs: float64(),
    Definition: 'json',
  },
};

function workflowCatalogRow(
  entry: WorkflowEntry,
  changes: CatalogChanges,
  catalogs: WorkspaceCatalogs,
): WorkflowListingRow {
  const { definition, source } = entry.resolved;
  const { execute } = source;
  return {
    ...catalogFileFields(entry.path, entry.ref, entry.name, entry.fileFrame),
    Enabled: definition.enabled,
    Change: changes.get(entry.ref) ?? null,
    Title: definition.title,
    Description: definition.description ?? null,
    GuideBlock:
      definition.guide === undefined
        ? null
        : new EncodedJson(
            workflowGuideBlock(definition.guide, entry.path, entry.resolved.contextDocuments),
          ),
    Kind: workflowKind(source),
    Detection: 'detect' in execute,
    ObservedRoute:
      'detect' in execute
        ? (resolveObservedRoute(
            resolvedDetectionBase(execute.detect),
            entry.fileFrame === null
              ? null
              : { routes: catalogs.descendantRoutesOf(entry.fileFrame.frameDocumentId) },
          )?.routeId ?? null)
        : null,
    Stateful: source.stateful,
    Scheduled: definition.schedule !== false,
    Schedule: scheduleSummary(definition),
    IntervalMs: intervalMs(definition),
    Definition: new EncodedJson(definition),
    Error: null,
  };
}

/** What a workflow executes, as one word: the detection variant, or `pipeline` for authored steps. */
export type WorkflowKind = 'pipeline' | DetectionKind;

export function workflowKind(workflow: WorkflowNode['source']): WorkflowKind {
  const { execute } = workflow;
  return 'steps' in execute ? 'pipeline' : detectionEntry(execute.detect)[0];
}

/** The schedule as one short phrase: `every 5m`, `daily at 07:00`, `weekly on monday`, `monthly on day 1`, or `off`. */
export function scheduleSummary(definition: WorkflowDefinition): string {
  const { schedule } = definition;
  if (schedule === false) {
    return 'off';
  }
  if (typeof schedule.every === 'string') {
    return `every ${schedule.every}`;
  }
  return calendarSummary(schedule.every);
}

function calendarSummary(calendar: WorkflowCalendar): string {
  if ('day' in calendar) {
    return `daily${at(calendar.day.at)}`;
  }
  if ('week' in calendar) {
    const on = calendar.week.on === undefined ? '' : ` on ${calendar.week.on}`;
    return `weekly${on}${at(calendar.week.at)}`;
  }
  const on = calendar.month.on === undefined ? '' : ` on day ${calendar.month.on}`;
  return `monthly${on}${at(calendar.month.at)}`;
}

function at(time: string | undefined): string {
  return time === undefined ? '' : ` at ${time}`;
}

/** Milliseconds between runs of a duration schedule; `null` for a calendar schedule or none. */
function intervalMs(definition: WorkflowDefinition): number | null {
  const { schedule } = definition;
  return schedule !== false && typeof schedule.every === 'string'
    ? parseWorkflowDuration(schedule.every)
    : null;
}

/** `row` with its definition and guide block as plain values, as `workflow list` returns it. */
export function workflowCatalogRowOf(row: WorkflowListingRow): WorkflowCatalogRow {
  const GuideBlock = row.GuideBlock?.value ?? null;
  return row.Error === null
    ? { ...row, GuideBlock, Definition: row.Definition.value }
    : { ...row, GuideBlock, Definition: row.Definition?.value ?? null };
}

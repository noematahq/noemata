import { bool, float64, utf8 } from '@uwdata/flechette';
import type {
  AnalyzeConsumer,
  AnalyzeCost,
  ResourceAnalysisFactRow,
  ResourceAnalyzeResult,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import { Table } from '@noemata/table/table.ts';

const FACT_COLUMN_TYPES = {
  ResourceRef: utf8(),
  Name: utf8(),
  Path: utf8(),
  Kind: utf8(),
  Enabled: bool(),
  Source: utf8(),
  Plan: utf8(),
  ConsumerKind: utf8(),
  FrameId: utf8(),
  WorkflowRef: utf8(),
  Executions: float64(),
  ReadRows: float64(),
  ReadBytes: float64(),
  ServerMs: float64(),
  ConsumerExecutions: float64(),
  ConsumerReadBytes: float64(),
  ConsumerServerMs: float64(),
  TotalExecutions: float64(),
  TotalReadBytes: float64(),
  TotalServerMs: float64(),
} satisfies Record<keyof ResourceAnalysisFactRow, unknown>;

const FACT_COLUMNS = Object.keys(FACT_COLUMN_TYPES) as Array<keyof ResourceAnalysisFactRow>;

/** Null plan, consumer, and answered-cost fields for a declaration that answers no plan. */
const NO_PLAN = {
  Plan: null,
  ConsumerKind: null,
  FrameId: null,
  WorkflowRef: null,
  Executions: null,
  ReadRows: null,
  ReadBytes: null,
  ServerMs: null,
  ConsumerExecutions: null,
  ConsumerReadBytes: null,
  ConsumerServerMs: null,
} satisfies Partial<ResourceAnalysisFactRow>;

/**
 * Returns one row per declaration, answered plan, and consumer group in
 * `result`, preserving result order. A declaration with no answered plans has
 * one row with null plan, consumer, and answered-cost fields.
 */
function resourceAnalysisFactRows(result: ResourceAnalyzeResult): ResourceAnalysisFactRow[] {
  const consumerTotals = new Map<string, AnalyzeCost>();
  for (const { consumer, totals } of result.consumers) {
    consumerTotals.set(consumerKey(consumer), totals);
  }
  const { totals } = result;
  const rows: ResourceAnalysisFactRow[] = [];
  for (const declaration of result.declarations) {
    const hash = declaration.ref.lastIndexOf('#');
    const base = {
      ResourceRef: declaration.ref,
      Name: declaration.ref.slice(hash + 1),
      Path: declaration.ref.slice(0, hash),
      Kind: declaration.kind,
      Enabled: declaration.enabled,
      Source: declaration.source,
      TotalExecutions: totals.executions,
      TotalReadBytes: totals.read_bytes,
      TotalServerMs: totals.server_ms,
    };
    if (declaration.answered.length === 0) {
      rows.push({ ...base, ...NO_PLAN });
      continue;
    }
    for (const { plan, consumers } of declaration.answered) {
      for (const cost of consumers) {
        const { consumer } = cost;
        const consumerTotal = consumer === null ? null : consumerTotals.get(consumerKey(consumer))!;
        rows.push({
          ...base,
          Plan: plan,
          ConsumerKind: consumer === null ? null : 'page' in consumer ? 'page' : 'workflow',
          FrameId: consumer !== null && 'page' in consumer ? consumer.page.frame_id : null,
          WorkflowRef: consumer !== null && 'workflow' in consumer ? consumer.workflow.ref : null,
          Executions: cost.executions,
          ReadRows: cost.read_rows,
          ReadBytes: cost.read_bytes,
          ServerMs: cost.server_ms,
          ConsumerExecutions: consumerTotal?.executions ?? null,
          ConsumerReadBytes: consumerTotal?.read_bytes ?? null,
          ConsumerServerMs: consumerTotal?.server_ms ?? null,
        });
      }
    }
  }
  return rows;
}

/**
 * Returns the table that `resource analyze` resolves to through
 * `@expr/command`, with columns typed as {@link ResourceAnalysisFactRow} even
 * when `result` has no declarations.
 */
export function resourceAnalysisTable(result: ResourceAnalyzeResult): Table {
  const rows = resourceAnalysisFactRows(result);
  return Table.fromArrays(
    Object.fromEntries(FACT_COLUMNS.map((name) => [name, rows.map((row) => row[name])])),
    { types: FACT_COLUMN_TYPES },
  );
}

/** Returns the key used to match `consumer` with its totals in the result. */
function consumerKey(consumer: AnalyzeConsumer): string {
  return 'workflow' in consumer
    ? `workflow:${consumer.workflow.ref}`
    : `page:${consumer.page.frame_id}`;
}

import { readFileSync } from 'node:fs';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import type {
  FramesIntegrationContext,
  IntegrationDataset,
} from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { ScenarioHost } from './detection_scenario.ts';

const VIEW_PATH = '@frames/@core/views/workflows.frame.json';
const viewFile = new URL(
  '../../../../../packages/integrations/core/@core/views/workflows.frame.json',
  import.meta.url,
);
const detectionsViewFile = new URL(
  '../../../../../packages/integrations/core/@core/views/detections.frame.json',
  import.meta.url,
);

/** The scenario host of `@core/views/workflows` over the supplied dataset. */
export async function coreWorkflowsHost(
  ctx: FramesIntegrationContext,
  dataset: IntegrationDataset,
  logsWith: Record<string, string>,
): Promise<ScenarioHost> {
  const logs = { from: dataset.tableName('logs'), timestamp: 'Timestamp' };
  const imports: Record<string, ViewDefinition> = {
    '@opentelemetry/views/logs': { tables: { logs: { table: { ...logs, with: logsWith } } } },
    '@opentelemetry/views/traces': {
      tables: { traces: { table: { from: dataset.tableName('traces'), timestamp: 'Timestamp' } } },
    },
    '@opentelemetry/views/metrics_gauge': {
      tables: {
        metrics_gauge: {
          timeseries: {
            from: dataset.tableName('metricsGauge'),
            timestamp: 'TimeUnix',
            identity: ['ServiceName', 'MetricName', 'Attributes'],
          },
        },
      },
    },
    '@noemata/views/clickhouse_cost': {
      tables: { noemata_queries: { table: { ...logs, with: { WorkflowRef: "''" } } } },
    },
  };
  const document = MergedDocument.fromText(frameDocumentKind, readFileSync(viewFile, 'utf8'), {
    path: VIEW_PATH,
    cached: testInterning.cached,
  });
  const view = await new FrameViews(async (name) => {
    if (name === '@core/views/detections') {
      return MergedDocument.fromText(frameDocumentKind, readFileSync(detectionsViewFile, 'utf8'), {
        path: '@frames/@core/views/detections.frame.json',
        cached: testInterning.cached,
      });
    }
    const stub = imports[name];
    if (stub === undefined) {
      throw new Error(`coreWorkflowsHost: no stub for ${name}`);
    }
    return documentFromDefinition(
      frameDocumentKind,
      { view: stub },
      { path: `@frames/${name}.frame.json` },
    );
  }, ctx.engine.viewDialect).view(document);
  return new ScenarioHost(ctx.engine, { invocation: view.unscopedInvocation(), route: null });
}

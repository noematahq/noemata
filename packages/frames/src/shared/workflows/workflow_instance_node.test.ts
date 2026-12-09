import { describe, expect, test } from 'vitest';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import { releasedEntriesHeld } from '@noemata/sql/testing/released_entries.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  type NodeAccounting,
} from '@noemata/sql/node_accounting.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { q, type CachedQuery, type QueryNode } from '@noemata/sql/query_node.ts';
import type { PinnedConnector } from '@noemata/frames-schema/connectors/pinned_connector.ts';
import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import type { DetectionDefinition } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import { lowerNodeQuery } from '../testing/node_query_sql.ts';
import {
  nodeQueryRun,
  StructuredNodeQueryNode,
  type NodeQueryStep,
} from '../blocks/nodes/expressions/query/node_query.ts';
import { workflowNodeWithConnectors } from '../connectors/testing/pinned_connector_entries.ts';
import { STANDALONE_DOCUMENT } from '../document/standalone_document.ts';
import { testMeasure } from '../testing/test_measure.ts';
import { parameterizedViewOf } from '../testing/view_fixtures.ts';
import { workflowDetectionNode } from '../testing/workflow_detection_node.ts';
import { testWorkflowView } from '../testing/workflow_view.ts';
import { emptyViewInstance, ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { ViewInvocationNode } from '../view/model/view_invocation_node.ts';
import type { ParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import { workflowInstanceOf } from '../testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import { workflowDetectionStep } from './workflow_detection_step.ts';
import { WorkflowInvocationNode } from './workflow_invocation_node.ts';
import {
  ParameterizedWorkflowDefinitionNode,
  workflowTemplateNodes,
} from './parameterized_workflow_definition_node.ts';
import { WorkflowNode } from './workflow_node.ts';
import { workflowDefinitionHash } from './workflow_definition_hash.ts';
import { workflowHashOf } from './workflow_instance_hash.ts';
import type { WorkflowInstanceNode } from './workflow_instance_node.ts';
import { templateSettings } from './detection/detection_runtime_settings.ts';
import type { DetectionInstanceNode } from './detection/detection_instance_node.ts';
import { detectStepOf } from './detection/workflow_detection_steps.ts';

const counter = testMeasure({ counter: { value: '1', temporality: 'delta' } });
const parameterizedView = parameterizedViewOf({
  traces: {
    table: 'events',
    scalars: new Map([
      ['Good', { title: 'Good', measure: counter }],
      ['Total', { title: 'Total', measure: counter }],
      [
        'Availability',
        { title: 'Availability', measure: testMeasure({ sli: { good: 'Good', total: 'Total' } }) },
      ],
    ]),
  },
});

/** A host without tables, whose parameterized view {@link hostOf} replaces. */
const EMPTY_HOST = await testWorkflowView('svc', {
  '@frames/svc.frame.json': { view: { tables: {} } },
});

/** A host whose parameterized view is `view`. */
function hostOf(view: ParameterizedViewNode): ViewInstanceNode {
  return new ViewInstanceNode(ViewInvocationNode.unrouted(view), EMPTY_HOST.route, TEST_NODE_HOST);
}

const host = hostOf(parameterizedView);

const burnRate = (objective: unknown): DetectionDefinition =>
  ({
    burn_rate: {
      from: 'traces',
      group_by: 'ServiceName',
      sli: 'Availability',
      objective,
      window: '30d',
      alert: true,
    },
  }) as DetectionDefinition;

const SOURCE = { ref: '@frames/detectors.workflows.json#availability', contextDocuments: [] };

/** A resolved workflow detecting `detection`. */
function workflowNodeOf(detection: DetectionDefinition): WorkflowNode {
  return WorkflowNode.of(
    { enabled: true, title: 'Detector', schedule: false, execute: detection },
    SOURCE,
    TEST_NODE_HOST,
  );
}

/**
 * One resolved workflow per entry of `uses`. Each uses one `partial` template
 * that detects `detection`, with the entry as its params.
 */
function templatedWorkflows(
  detection: DetectionDefinition,
  uses: ReadonlyArray<Record<string, unknown>>,
  cached: CachedQuery = testInterning.cached,
): WorkflowNode[] {
  const template = workflowTemplateNodes(
    {
      templates: {
        workflows: {
          burn: {
            partial: {
              parameters: { type: 'object', properties: { objective: { type: 'number' } } },
              template: { execute: detection },
            },
          },
        },
      },
    },
    null,
    cached,
  ).get('burn');
  if (!(template instanceof ParameterizedWorkflowDefinitionNode)) {
    throw new Error('expected a parameterized workflow definition node');
  }
  return uses.map((params) => {
    const definition: WorkflowDefinition = {
      enabled: true,
      title: 'Detector',
      schedule: false,
      execute: detection,
      template: { ref: '@frames/slo.templates.json#/workflow/burn', params },
    };
    return new WorkflowNode(
      definition,
      new WorkflowInvocationNode(template, params),
      {
        ...SOURCE,
        connectors: new Map(),
      },
      TEST_NODE_HOST,
    );
  });
}

/**
 * The detection instance node of `instance`'s detect step under `dialect`, or
 * `null` when a run resolves its settings.
 */
function detectionOf(
  instance: WorkflowInstanceNode,
  dialect: QueryDialect = testDialect,
): DetectionInstanceNode | null {
  const step = detectStepOf(instance, dialect);
  if (step === null) {
    throw new TypeError('expected a detection step');
  }
  return step.runtimeSettings === null ? step.instance(null) : null;
}

/** The evaluation statement of a burn-rate detection for the occurrence ending at `end`. */
function evaluation(detection: DetectionInstanceNode | null, end: number): QueryNode {
  if (detection === null) {
    throw new TypeError('expected a detection instance');
  }
  const pipeline: unknown = detection.stages(null);
  const query = (
    pipeline as {
      '@expr/pipeline': [{ '@expr/burn_rate_evaluation': { '@expr/node_query': NodeQueryStep } }];
    }
  )['@expr/pipeline'][0]['@expr/burn_rate_evaluation']['@expr/node_query'];
  if (!StructuredNodeQueryNode.is(nodeQueryRun(query).query)) {
    throw new TypeError('expected a node query');
  }
  return lowerNodeQuery(
    query,
    { timezone: 'UTC', roundTimerange: false, timerange: { start: end - 60_000, end } },
    testDialect,
  ).node;
}

/** Every node of `root`, each once. */
function nodes(root: QueryNode): Set<QueryNode> {
  const seen = new Set<QueryNode>();
  // Invocations are read through their arguments, so the walk visits prepared bodies and slot values.
  const visit = (read: NodeRead): void => {
    if (!seen.has(read.node)) {
      seen.add(read.node);
      read.children().forEach(visit);
    }
  };
  seen.add(root);
  visit(NodeRead.of(root));
  return seen;
}

/**
 * The workflow instance and detection step nodes that `accounting` saw
 * constructed, and the reads of the values a workflow instance keeps: all
 * reads, and the reads that computed the value.
 */
function serializeInstanceWork(accounting: NodeAccounting) {
  const report = accounting.report();
  const nodes: Record<string, number> = { workflow_instance: 0, detection_step: 0 };
  for (const { kind, constructions } of report.totals) {
    if (kind in nodes) {
      nodes[kind]! += constructions;
    }
  }
  return {
    nodes,
    kept: Object.fromEntries(
      report.methods
        .filter(({ className }) => className === 'WorkflowInstanceNode')
        .map(({ method, calls, computed }) => [method, { calls, computed }] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
}

describe('WorkflowInstanceNode', () => {
  test('a disposed instance releases its kept values, and a read that would build one throws', () => {
    const instance = workflowInstanceOf(workflowNodeOf(burnRate(99.9)), host);
    const hash = workflowHashOf(instance);
    detectionOf(instance);
    instance[Symbol.dispose]();
    const reads = [
      () => workflowHashOf(instance),
      () => workflowDefinitionHash(instance),
      () => detectStepOf(instance, testDialect),
    ].map((read) => {
      try {
        read();
        return 'read';
      } catch (error) {
        return NodeHostDisposedError.is(error) ? error.message : String(error);
      }
    });
    const message = `The instance of the workflow ${SOURCE.ref} was used after its disposal.`;
    expect({ hash: typeof hash, disposed: instance.disposed, reads }).toEqual({
      hash: 'string',
      disposed: true,
      reads: [message, message, message],
    });
  });

  test('an instance keeps the detection of its detect step for the last dialect', () => {
    const instance = workflowInstanceOf(workflowNodeOf(burnRate(99.9)), host);
    const first = detectionOf(instance);
    const same = detectionOf(instance) === first;
    const clickhouse = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS);
    const other = detectionOf(instance, clickhouse);
    expect({
      planned: first !== null,
      same,
      other: other === first,
      keptOther: detectionOf(instance, clickhouse) === other,
      back: detectionOf(instance) === first,
    }).toEqual({
      planned: true,
      same: true,
      other: false,
      keptOther: true,
      back: false,
    });
  });

  test('an execute of steps has no detect step', () => {
    const instance = workflowInstanceOf(
      WorkflowNode.of(
        {
          enabled: true,
          title: 'Steps',
          schedule: false,
          execute: { steps: [{ '@expr/literal': 1 }] },
        },
        SOURCE,
        TEST_NODE_HOST,
      ),
      host,
    );
    expect(detectStepOf(instance, testDialect)).toBeNull();
  });

  test('constructing an instance lowers nothing, and its occurrences compute each kept value once', ({
    onTestFinished,
  }) => {
    const workflow = workflowNodeOf(burnRate(99.9));
    const accounting = enableNodeAccounting();
    onTestFinished(disableNodeAccounting);

    const instance = workflowInstanceOf(workflow, host);
    const constructed = serializeInstanceWork(accounting);
    const hashes = new Set<string>();
    for (let occurrence = 0; occurrence < 3; occurrence++) {
      detectStepOf(instance, testDialect);
      hashes.add(workflowHashOf(instance));
      hashes.add(workflowDefinitionHash(instance));
    }
    expect({ constructed, occurrences: serializeInstanceWork(accounting) }).toEqual({
      constructed: { nodes: { workflow_instance: 1, detection_step: 0 }, kept: {} },
      occurrences: {
        nodes: { workflow_instance: 1, detection_step: 1 },
        kept: {
          definitionHash: { calls: 3, computed: 1 },
          detectStep: { calls: 3, computed: 1 },
          workflowHash: { calls: 3, computed: 1 },
        },
      },
    });
    expect(hashes.size).toBe(2);
  });

  test('the workflows of one host frame read one route record and the host document', () => {
    const first = workflowInstanceOf(workflowNodeOf(burnRate(99.9)), EMPTY_HOST);
    const second = workflowInstanceOf(workflowNodeOf(burnRate(99)), EMPTY_HOST);
    expect({
      route: first.route,
      shared: first.route === second.route,
      document: first.document === EMPTY_HOST.view.document,
      contextDocuments: first.contextDocuments === first.workflow.contextDocuments,
      stateKey: first.stateKey,
      pageId: first.pageId,
      local: first.local,
    }).toEqual({
      route: {
        routeId: 'svc',
        frameId: 'svc',
        hostRouteId: 'svc',
        hostFrameId: '',
        viewSourceId: 'svc',
      },
      shared: true,
      document: true,
      contextDocuments: true,
      stateKey: SOURCE.ref,
      pageId: null,
      local: false,
    });
  });

  test('a workflow without a host frame runs on a view instance of the empty view', () => {
    const view = emptyViewInstance(TEST_NODE_HOST);
    const instance = workflowInstanceOf(
      WorkflowNode.of(
        {
          enabled: true,
          title: 'Local steps',
          schedule: false,
          execute: { steps: [{ '@expr/literal': 1 }] },
        },
        { ref: '@frames/checks.local/probe.workflows.json#probe', contextDocuments: [] },
        TEST_NODE_HOST,
      ),
      view,
    );
    expect({
      route: instance.route,
      document: instance.document === STANDALONE_DOCUMENT,
      path: instance.workflow.path,
      local: instance.local,
    }).toEqual({
      route: null,
      document: true,
      path: '@frames/checks.local/probe.workflows.json',
      local: true,
    });
  });

  test('a resolved workflow holds the entries of its pinned connectors and builds the map of its secrets once', () => {
    const connector: PinnedConnector = {
      execute: { '@expr/literal': 1 },
      path: '@frames/hooks.connectors.json',
      source_path: '@frames/hooks.connectors.json',
      enabled: true,
      parameters: { type: 'object', properties: {} },
      params: {},
    };
    const secret: SecretDefinition = { source: { env: { name: 'HOOK_TOKEN' } } };
    const definition: WorkflowDefinition = {
      enabled: true,
      title: 'Steps',
      schedule: false,
      execute: { steps: [{ '@expr/literal': 1 }] },
      connector_sources: { '@frames/hooks.connectors.json#post': connector },
      secret_sources: { '@frames/token.secret.json': secret },
    };
    const workflow = workflowNodeWithConnectors(definition, SOURCE);
    const none = workflowNodeOf(burnRate(99.9));
    expect({
      connectors:
        workflow.connectors.get('@frames/hooks.connectors.json#post')?.connector === connector,
      secrets: workflow.secrets.get('@frames/token.secret.json') === secret,
      kept: workflow.secrets === workflow.secrets,
      none: [none.connectors.size, none.secrets.size],
    }).toEqual({ connectors: true, secrets: true, kept: true, none: [0, 0] });
    // `of` builds a workflow without connector entries, so it refuses a definition that pins one.
    expect(() => WorkflowNode.of(definition, SOURCE, TEST_NODE_HOST)).toThrow(
      /pins @frames\/hooks\.connectors\.json#post/,
    );
  });

  test('two uses of a template share its detection node and build a detection for their own params', () => {
    const [strict, lenient] = templatedWorkflows(burnRate({ '@expr/get_context': 'objective' }), [
      { objective: 99.9 },
      { objective: 99 },
    ]);
    const strictDetection = detectionOf(workflowInstanceOf(strict!, host));
    const lenientDetection = detectionOf(workflowInstanceOf(lenient!, host));
    expect({
      node: workflowDetectionNode(strict!.source) === workflowDetectionNode(lenient!.source),
      strict: strictDetection !== null,
      lenient: lenientDetection !== null,
      instances: strictDetection === lenientDetection,
    }).toEqual({ node: true, strict: true, lenient: true, instances: false });
  });

  test('uses of a template whose settings hold no expression share the settings and the parts', () => {
    const [first, second] = templatedWorkflows(burnRate(99.9), [{}, { objective: 99 }]);
    expect(workflowDetectionStep(first!.source)).not.toBeNull();
    expect(workflowDetectionStep(first!.source)).toBe(workflowDetectionStep(second!.source));
  });

  test('leaves a setting that reads a value other than a template parameter to the run', () => {
    expect(
      detectionOf(
        workflowInstanceOf(
          templatedWorkflows(burnRate({ '@expr/get_context': 'objective' }), [{}])[0]!,
          host,
        ),
      ),
    ).toBeNull();
    expect(
      detectionOf(
        workflowInstanceOf(workflowNodeOf(burnRate({ '@expr/state': 'objective' })), host),
      ),
    ).toBeNull();
  });

  test('the detect step keeps the detection it builds, and a detection that a run builds is not kept', () => {
    const stepOf = (objective: unknown) => {
      const step = detectStepOf(
        workflowInstanceOf(workflowNodeOf(burnRate(objective)), host),
        testDialect,
      );
      if (step === null) {
        throw new TypeError('expected a detection step');
      }
      return step;
    };
    const perRun = stepOf({ '@expr/state': 'objective' });
    // The settings as a run evaluates them: the step's, with the objective resolved.
    const authored = perRun.runtimeSettings as { burn_rate: Record<string, unknown> };
    const settings = { burn_rate: { ...authored.burn_rate, objective: 99.9 } };
    const built = perRun.instance(settings);
    expect({
      kept: stepOf(99.9).instance(null).body.kept,
      built: built.body.kept,
      rebuilt: perRun.instance(settings) !== built,
    }).toEqual({ kept: true, built: false, rebuilt: true });
  });

  test('a detection that a run builds with repeated settings adds nothing to the table of its definition after the first run', () => {
    const table = q.table();
    const [workflow] = templatedWorkflows(
      burnRate({ '@expr/state': 'objective' }),
      [{}],
      table.cached,
    );
    const step = detectStepOf(workflowInstanceOf(workflow!, host), testDialect);
    if (step === null) {
      throw new TypeError('expected a detection step');
    }
    const authored = step.runtimeSettings as { burn_rate: Record<string, unknown> };
    const definitionSize = table.size;
    /** The size of the table after a run with `objective` built its detection and lowered its evaluation. */
    const sizeAfterRun = (objective: number, end: string): number => {
      const built = step.instance({ burn_rate: { ...authored.burn_rate, objective } });
      evaluation(built, Date.parse(end));
      return table.size;
    };
    const first = sizeAfterRun(99.9, '2026-11-04T12:00:00Z');
    expect({
      stored: first > definitionSize,
      growth: [
        sizeAfterRun(99.9, '2026-11-04T12:01:00Z') - first,
        sizeAfterRun(99.9, '2026-11-04T12:02:00Z') - first,
        sizeAfterRun(99.9, '2026-11-04T12:03:00Z') - first,
      ],
    }).toEqual({ stored: true, growth: [0, 0, 0] });
  });

  test('a release deletes the entries of the detections that runs built and keeps those of the workflow instance', async () => {
    const table = q.table();
    const [workflow] = templatedWorkflows(
      burnRate({ '@expr/state': 'objective' }),
      [{}],
      table.cached,
    );
    const instance = workflowInstanceOf(workflow!, host);
    const step = detectStepOf(instance, testDialect);
    if (step === null) {
      throw new TypeError('expected a detection step');
    }
    const authored = step.runtimeSettings as { burn_rate: Record<string, unknown> };
    /** The size of the table after a run with `objective`. A function, so that no frame keeps the run's detection. */
    const sizeAfterRun = (objective: number): number => {
      const built = step.instance({ burn_rate: { ...authored.burn_rate, objective } });
      evaluation(built, Date.parse('2026-11-04T12:00:00Z'));
      return table.size;
    };
    const first = sizeAfterRun(99.9);
    const second = sizeAfterRun(99.5);
    const before = sizeAfterRun(99.1);
    const distinct = [second > first, before > second];
    // The owners of a store after the runs: the workflow and its instance on a host.
    const held = await releasedEntriesHeld(
      table,
      () => {
        const mark = table.mark();
        mark.value([workflow, instance]);
        table.release(mark);
      },
      collectGarbage,
    );
    const released = table.size;
    expect({
      distinct,
      released: [released < first, before - released > before - first],
      held: held.map((entry) => entry.constructor.name),
      storedAgain: sizeAfterRun(99.9) > released,
      keptStep: detectStepOf(instance, testDialect) === step,
    }).toEqual({
      distinct: [true, true],
      released: [true, true],
      held: [],
      storedAgain: true,
      keptStep: true,
    });
  });

  test('a later occurrence binds an evaluation equal to the first', () => {
    const detection = detectionOf(workflowInstanceOf(workflowNodeOf(burnRate(99.9)), host));
    const first = nodes(evaluation(detection, Date.parse('2026-11-04T12:00:00Z')));
    const second = nodes(evaluation(detection, Date.parse('2026-11-04T12:01:00Z')));
    const firstKeys = new Set([...first].map((node) => node.exactKey));
    const rebound = [...second].filter((node) => !firstKeys.has(node.exactKey));
    const kinds = Object.groupBy(rebound, (node) => node.kind);
    // The level contexts name the statement's levels, and the occurrence's
    // window arrives with the root context, so every node equals a node of the
    // first occurrence.
    expect(
      Object.fromEntries(Object.entries(kinds).map(([kind, of]) => [kind, of!.length])),
    ).toEqual({});
  });
});

describe('templateSettings', () => {
  test('reads template parameters and literals, and declines any other expression', () => {
    const params = { objective: 99.5, window: '7d' };
    expect(
      templateSettings(
        {
          burn_rate: {
            objective: { '@expr/get_context': 'objective' },
            window: { '@expr/literal': '30d' },
            alert: { for: [{ '@expr/get_context': 'window' }] },
          },
        },
        params,
      ),
    ).toEqual({
      value: { burn_rate: { objective: 99.5, window: '30d', alert: { for: ['7d'] } } },
    });
    expect(templateSettings({ limit: { '@expr/get_context': 'limit' } }, params)).toBeNull();
  });
});

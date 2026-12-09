import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { PairedQueryDefinitionNode } from '@noemata/frames/shared/blocks/nodes/expressions/query/paired_query_definition_node.ts';
import { QueryDefinitionNode } from '@noemata/frames/shared/blocks/nodes/expressions/query/query_definition_node.ts';
import { ConnectorDefinitionNode } from '@noemata/frames/shared/connectors/connector_definition_node.ts';
import { ConnectorsFileDefinitionNode } from '@noemata/frames/shared/connectors/connectors_file_definition_node.ts';
import { ParameterizedConnectorDefinitionNode } from '@noemata/frames/shared/connectors/parameterized_connector_definition_node.ts';
import { InstanceStatement } from '@noemata/frames/shared/db/instance_statement.ts';
import { PreparedStatement } from '@noemata/frames/shared/db/prepared_statement.ts';
import { LevelShape } from '@noemata/frames/shared/db/level_shape.ts';
import { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import { ResolvedNodeHost, ResolvedView } from '@noemata/frames/shared/store/resolved_node_host.ts';
import { ParameterizedResourceDefinitionNode } from '@noemata/frames/shared/db/resources/parameterized_resource_definition_node.ts';
import { ResourceDefinitionNode } from '@noemata/frames/shared/db/resources/resource_definition_node.ts';
import { ResourceNode } from '@noemata/frames/shared/db/resources/resource_node.ts';
import { ResourcesFileDefinitionNode } from '@noemata/frames/shared/db/resources/resources_file_definition_node.ts';
import { DocumentDefinitionNode } from '@noemata/frames/shared/document/document_definition_node.ts';
import { FrameDefinitionNode } from '@noemata/frames/shared/document/frame_definition_node.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { PageDefinitionNode } from '@noemata/frames/shared/document/page_definition_node.ts';
import { PageInstanceNode } from '@noemata/frames/shared/document/page_instance_node.ts';
import {
  NotebookCellDocument,
  SourceDocument,
} from '@noemata/frames/shared/document/source_document.ts';
import {
  ParameterizedViewDefinitionNode,
  ViewDefinitionNode,
} from '@noemata/frames/shared/document/view_definition_node.ts';
import {
  ViewImportDefinitionNode,
  ViewParameterizedTableDefinitionNode,
  ViewTableDefinitionNode,
  ViewTimeseriesDefinitionNode,
} from '@noemata/frames/shared/document/view_relation_definition_node.ts';
import { ViewScalarsDefinitionNode } from '@noemata/frames/shared/document/view_scalars_definition_node.ts';
import { OverrideDocument } from '@noemata/frames/shared/override/override_document.ts';
import { SecretDocument } from '@noemata/frames/shared/secrets/secret_document.ts';
import { TemplatesFileDefinitionNode } from '@noemata/frames/shared/templates/templates_file_definition_node.ts';
import {
  ParameterizedViewNode,
  ParameterizedViewRelationNode,
} from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { ViewInvocationNode } from '@noemata/frames/shared/view/model/view_invocation_node.ts';
import { ViewNode } from '@noemata/frames/shared/view/model/view_node.ts';
import { ViewRelationNode } from '@noemata/frames/shared/view/model/view_relation_node.ts';
import {
  ViewExpressionScalarNode,
  ViewMeasureScalarNode,
} from '@noemata/frames/shared/view/model/view_scalar_node.ts';
import { AlertMachine } from '@noemata/frames/shared/workflows/detection/alert_machine.ts';
import {
  BurnRateInstanceNode,
  ChangesInstanceNode,
  DetectionStepNode,
  ExtractInstanceNode,
  SeenInstanceNode,
  ThresholdInstanceNode,
  ValueChangeInstanceNode,
} from '@noemata/frames/shared/workflows/detection/detection_instance_node.ts';
import { ParameterizedWorkflowDefinitionNode } from '@noemata/frames/shared/workflows/parameterized_workflow_definition_node.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { WorkflowDefinitionNode } from '@noemata/frames/shared/workflows/workflow_definition_node.ts';
import { WorkflowInstanceNode } from '@noemata/frames/shared/workflows/workflow_instance_node.ts';
import { WorkflowInvocationNode } from '@noemata/frames/shared/workflows/workflow_invocation_node.ts';
import { WorkflowsFileDefinitionNode } from '@noemata/frames/shared/workflows/workflows_file_definition_node.ts';
import { SharedInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import { QueryTemplate, QueryTemplateInstance } from '@noemata/sql/query_template.ts';
import { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import {
  attributeHeap,
  breakDownClass,
  bytesByOwner,
  internedFirst,
  OWNER_GROUPS,
  pathsAround,
  PLANNED_OWNERS,
  type OwnerGroup,
} from './heap_attribution.ts';
import { HeapGraph, readHeapSnapshot } from './heap_snapshot.ts';
import { writeSyntheticSnapshot, type SyntheticNode } from './testing/synthetic_snapshot.ts';

/**
 * The root holds a `Holder` whose `machine` field holds an `AlertMachine`.
 * The machine holds a `QueryTemplate` and a shared `Object`, which the
 * template also holds. The template owns an `ArrayBuffer` backing store. A
 * WeakMap table under the root maps the machine to a value, and the root holds
 * one object only weakly.
 */
const NODES: SyntheticNode[] = [
  {
    type: 'synthetic',
    name: '',
    size: 0,
    edges: [
      { type: 'property', name: 'holder', to: 1 },
      { type: 'property', name: 'table', to: 6 },
      { type: 'weak', name: 'gone', to: 8 },
    ],
  },
  {
    type: 'object',
    name: 'Holder',
    size: 10,
    edges: [{ type: 'property', name: 'machine', to: 2 }],
  },
  {
    type: 'object',
    name: 'AlertMachine',
    size: 100,
    edges: [
      { type: 'property', name: '#template', to: 3 },
      { type: 'property', name: '#shared', to: 4 },
    ],
  },
  {
    type: 'object',
    name: 'QueryTemplate',
    size: 50,
    edges: [
      { type: 'property', name: '#shared', to: 4 },
      { type: 'property', name: '#bind', to: 5 },
    ],
  },
  { type: 'object', name: 'Object', size: 30, edges: [] },
  { type: 'native', name: 'system / JSArrayBufferData', size: 1000, edges: [] },
  {
    type: 'array',
    name: '(ephemeron table)',
    size: 5,
    edges: [
      {
        type: 'internal',
        name: '3 / part of key (AlertMachine @5) -> value (Object @15) pair in WeakMap (table @13)',
        to: 7,
      },
    ],
  },
  { type: 'object', name: 'Object', size: 11, edges: [] },
  { type: 'string', name: 'only "weakly" held', size: 7, edges: [] },
];

let directory: string;
let graph: HeapGraph;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'heap-attribution-'));
  const path = join(directory, 'synthetic.heapsnapshot');
  await writeSyntheticSnapshot(path, NODES);
  graph = new HeapGraph(await readHeapSnapshot(path));
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

test('the reader keeps names, sizes, and escaped strings', () => {
  expect(
    Array.from({ length: graph.nodeCount }, (_, node) => [graph.label(node), graph.selfSize(node)]),
  ).toEqual(
    NODES.map((node, index) => [
      index === 0
        ? '(synthetic)'
        : node.type === 'object' || node.type === 'native'
          ? node.name
          : `(${node.type})`,
      node.size,
    ]),
  );
  expect(graph.name(8)).toBe('only "weakly" held');
});

test('reachability skips weak edges and holds WeakMap values while their key lives', () => {
  expect(graph.bytes(graph.reachableFromRoot)).toEqual({ heap: 206, buffers: 1000 });
  const withoutMachine = graph.reachable(graph.objectsNamed(new Set(['AlertMachine'])).nodes);
  expect(graph.bytesLost(withoutMachine)).toEqual({ heap: 191, buffers: 1000 });
});

test('the partition gives shared bytes to the row that cuts their last path', () => {
  const attribution = attributeHeap(graph, [
    { label: 'templates', owner: PLANNED_OWNERS.rest, classes: ['QueryTemplate'] },
    { label: 'machines', owner: PLANNED_OWNERS.workflowRuntimeHost, classes: ['AlertMachine'] },
    { label: 'absent', owner: PLANNED_OWNERS.pageRenderHost, classes: ['LevelShape'] },
  ]);
  expect(attribution).toEqual({
    reachable: { heap: 206, buffers: 1000 },
    rows: [
      {
        label: 'templates',
        owner: PLANNED_OWNERS.rest,
        objects: 1,
        exclusive: { heap: 50, buffers: 1000 },
        partition: { heap: 50, buffers: 1000 },
      },
      {
        label: 'machines',
        owner: PLANNED_OWNERS.workflowRuntimeHost,
        objects: 1,
        exclusive: { heap: 191, buffers: 1000 },
        partition: { heap: 141, buffers: 0 },
      },
      {
        label: 'absent',
        owner: PLANNED_OWNERS.pageRenderHost,
        objects: 0,
        exclusive: { heap: 0, buffers: 0 },
        partition: { heap: 0, buffers: 0 },
      },
    ],
    other: { heap: 15, buffers: 0 },
    otherByLabel: new Map([
      ['(synthetic)', 0],
      ['Holder', 10],
      ['(array)', 5],
    ]),
  });
});

test('a class breakdown names holders and the bytes of each field', () => {
  expect(breakDownClass(graph, 'QueryTemplate')).toEqual({
    className: 'QueryTemplate',
    objects: 1,
    exclusive: { heap: 50, buffers: 1000 },
    holders: [['AlertMachine.#template', 1]],
    fields: [['#bind', { heap: 0, buffers: 1000 }]],
  });
  expect(breakDownClass(graph, 'AlertMachine').holders).toEqual([['Holder.machine', 1]]);
});

test('the paths around a class lead to the instances that stay reachable without it', () => {
  expect({
    withoutTemplates: pathsAround(graph, 'Object', 'QueryTemplate'),
    withoutMachines: pathsAround(graph, 'Object', 'AlertMachine'),
  }).toEqual({
    withoutTemplates: ['(array).[WeakMap value]', 'Holder.machine → AlertMachine.#shared'],
    withoutMachines: [],
  });
});

/**
 * A module variable `nodeCaches` holds a `Map` of two interned nodes. A
 * `WorkflowDefinitionNode` under the root holds one of them and a node that no
 * cache holds.
 */
const INTERNED_NODES: SyntheticNode[] = [
  {
    type: 'synthetic',
    name: '',
    size: 0,
    edges: [
      { type: 'property', name: 'module', to: 1 },
      { type: 'property', name: 'definition', to: 3 },
    ],
  },
  {
    type: 'object',
    name: 'system / Context',
    size: 4,
    edges: [{ type: 'context', name: 'nodeCaches', to: 2 }],
  },
  {
    type: 'object',
    name: 'Map',
    size: 8,
    edges: [
      { type: 'element', name: 0, to: 4 },
      { type: 'element', name: 1, to: 6 },
    ],
  },
  {
    type: 'object',
    name: 'WorkflowDefinitionNode',
    size: 20,
    edges: [
      { type: 'property', name: 'shared', to: 4 },
      { type: 'property', name: 'own', to: 5 },
    ],
  },
  { type: 'object', name: 'QueryBinaryNode', size: 40, edges: [] },
  { type: 'object', name: 'QueryLiteralNode', size: 30, edges: [] },
  { type: 'object', name: 'QueryCaseNode', size: 50, edges: [] },
];

test('an interned node counts in the interned row, or with its owner when that row is first', async () => {
  const path = join(directory, 'interned.heapsnapshot');
  await writeSyntheticSnapshot(path, INTERNED_NODES);
  const interned = new HeapGraph(await readHeapSnapshot(path));
  const groups: OwnerGroup[] = [
    {
      label: 'definitions',
      owner: PLANNED_OWNERS.definitions,
      classes: ['WorkflowDefinitionNode'],
    },
    { label: 'interned', owner: PLANNED_OWNERS.interned, classes: [], variables: ['nodeCaches'] },
  ];
  const heap = (attribution: ReturnType<typeof attributeHeap>) =>
    Object.fromEntries([
      ...attribution.rows.map((row) => [row.label, row.partition.heap]),
      ['other', attribution.other.heap],
    ]);
  const owned = attributeHeap(interned, groups);
  expect({
    owned: heap(owned),
    shared: heap(attributeHeap(interned, internedFirst(groups))),
    byOwner: Object.fromEntries(bytesByOwner(owned).map(([owner, bytes]) => [owner, bytes.heap])),
  }).toEqual({
    owned: { definitions: 50, interned: 98, other: 4 },
    shared: { interned: 58, definitions: 90, other: 4 },
    byOwner: {
      [PLANNED_OWNERS.workflowRuntimeHost]: 0,
      [PLANNED_OWNERS.pageRenderHost]: 0,
      [PLANNED_OWNERS.resolved]: 0,
      [PLANNED_OWNERS.definitions]: 50,
      [PLANNED_OWNERS.interned]: 98,
      [PLANNED_OWNERS.rest]: 4,
    },
  });
});

test('the rows name the classes of every tier, so a renamed class fails here', () => {
  expect(Object.fromEntries(OWNER_GROUPS.map((group) => [group.label, group.classes]))).toEqual({
    LevelShape: [LevelShape.name],
    'prepared statements': [PreparedStatement.name],
    'instance statements': [InstanceStatement.name],
    'alert machines': [AlertMachine.name],
    'detection steps and instances': [
      DetectionStepNode.name,
      ThresholdInstanceNode.name,
      ExtractInstanceNode.name,
      ChangesInstanceNode.name,
      SeenInstanceNode.name,
      ValueChangeInstanceNode.name,
      BurnRateInstanceNode.name,
    ],
    'rest of the workflow instances': [WorkflowInstanceNode.name],
    'view instances': [ViewInstanceNode.name],
    'runtime host and its cache entries': [
      // The runtime host module declares the classes of its cache entry values and does not export them.
      'HostedWorkflow',
      'HostedView',
      WorkflowRuntimeHost.name,
    ],
    'page instances': [PageInstanceNode.name],
    'workflow nodes': [WorkflowNode.name],
    'resolved views and resources': [
      ViewInvocationNode.name,
      ParameterizedViewRelationNode.name,
      ParameterizedViewNode.name,
      ResourceNode.name,
      ViewExpressionScalarNode.name,
      ViewMeasureScalarNode.name,
      ViewRelationNode.name,
      ViewNode.name,
      ResolvedView.name,
      ResolvedNodeHost.name,
    ],
    'definition nodes': [
      WorkflowInvocationNode.name,
      WorkflowDefinitionNode.name,
      ParameterizedWorkflowDefinitionNode.name,
      WorkflowsFileDefinitionNode.name,
      ResourceDefinitionNode.name,
      ParameterizedResourceDefinitionNode.name,
      ResourcesFileDefinitionNode.name,
      ConnectorDefinitionNode.name,
      ParameterizedConnectorDefinitionNode.name,
      ConnectorsFileDefinitionNode.name,
      TemplatesFileDefinitionNode.name,
      QueryDefinitionNode.name,
      PairedQueryDefinitionNode.name,
      PageDefinitionNode.name,
      ViewScalarsDefinitionNode.name,
      ViewTableDefinitionNode.name,
      ViewTimeseriesDefinitionNode.name,
      ViewParameterizedTableDefinitionNode.name,
      ViewImportDefinitionNode.name,
      ViewDefinitionNode.name,
      ParameterizedViewDefinitionNode.name,
      FrameDefinitionNode.name,
      DocumentDefinitionNode.name,
    ],
    documents: [
      SourceDocument.name,
      // `documentKind` declares the document class of a file kind in its body.
      'KindDocument',
      OverrideDocument.name,
      NotebookCellDocument.name,
      SecretDocument.name,
      MergedDocument.name,
    ],
    // `InternedEntries` is not exported.
    'interned query nodes': [QueryInterningTable.name, 'InternedEntries'],
    'query templates': [QueryTemplate.name, QueryTemplateInstance.name],
    'in-memory plans': [SharedInMemoryPlan.name],
    // `LRUCache` is the class of the `lru-cache` package.
    'other caches': ['LRUCache'],
  });
});

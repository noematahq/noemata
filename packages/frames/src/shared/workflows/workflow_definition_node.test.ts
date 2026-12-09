import { expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  type NodeAccounting,
} from '@noemata/sql/node_accounting.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { workflowDetectionNode } from '../testing/workflow_detection_node.ts';
import { ParameterizedWorkflowDefinitionNode } from './parameterized_workflow_definition_node.ts';
import { WorkflowInvocationNode } from './workflow_invocation_node.ts';
import { workflowsDocumentKind } from './workflows_document_kind.ts';

const WORKFLOW_KINDS = [
  'workflow_definition',
  'parameterized_workflow_definition',
  'workflow_invocation',
  'detection',
];

/**
 * The workflow nodes and detection nodes that `accounting` saw constructed, by
 * kind, and the reads of `detectionStep` by node class: all reads, and the
 * reads that lowered or resolved a detection.
 */
function serializeWork(accounting: NodeAccounting) {
  const report = accounting.report();
  const constructed = Object.fromEntries(WORKFLOW_KINDS.map((kind) => [kind, 0]));
  for (const { kind, constructions } of report.totals) {
    if (kind in constructed) {
      constructed[kind]! += constructions;
    }
  }
  return {
    constructed,
    detectionStep: Object.fromEntries(
      report.methods
        .filter(({ method }) => method === 'detectionStep')
        .map(({ className, calls, computed }) => [className, { calls, computed }]),
    ),
  };
}

test('a document parses without lowering a detection, and the first read lowers it once', ({
  onTestFinished,
}) => {
  const accounting = enableNodeAccounting();
  onTestFinished(disableNodeAccounting);

  const templates = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({
      templates: {
        workflows: {
          errors: {
            reference: { execute: { threshold: { from: 'logs', value: 'count()', limit: 5 } } },
          },
          burn: {
            partial: {
              parameters: {
                type: 'object',
                properties: { threshold: { type: 'number', default: 0.05 } },
              },
              template: {
                execute: {
                  threshold: {
                    emit: { log: {} },
                    from: 'traces',
                    value: 'ErrorRate',
                    alert: {
                      levels: { warning: { above: { '@expr/get_context': 'threshold' } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }),
    { path: '@frames/library.templates.json', cached: testInterning.cached },
  );
  const workflows = MergedDocument.fromText(
    workflowsDocumentKind,
    JSON.stringify({
      workflows: {
        slow: {
          title: 'Slow',
          enabled: true,
          schedule: false,
          execute: { threshold: { from: 'traces', value: 'max(Duration)', limit: 5 } },
        },
      },
    }),
    { path: '@frames/detectors.workflows.json', cached: testInterning.cached },
  );
  const parsed = serializeWork(accounting);

  const burn = templates.definitionNode.workflowTemplates.get('burn');
  if (!(burn instanceof ParameterizedWorkflowDefinitionNode)) {
    throw new Error('expected a parameterized workflow definition node');
  }
  const strict = new WorkflowInvocationNode(burn, { threshold: 0.01 });
  const lenient = new WorkflowInvocationNode(burn, { threshold: 0.05 });
  const bound = serializeWork(accounting);

  const slow = workflows.definitionNode.definitions.get('slow')!;
  const detections = new Set([
    workflowDetectionNode(strict),
    workflowDetectionNode(strict),
    workflowDetectionNode(lenient),
  ]);
  expect(workflowDetectionNode(slow)).toBe(workflowDetectionNode(slow));

  expect({
    parsed,
    bound,
    read: serializeWork(accounting),
    templateDetections: detections.size,
  }).toEqual({
    parsed: {
      constructed: {
        workflow_definition: 3,
        parameterized_workflow_definition: 1,
        workflow_invocation: 0,
        detection: 0,
      },
      detectionStep: {},
    },
    bound: {
      constructed: {
        workflow_definition: 3,
        parameterized_workflow_definition: 1,
        workflow_invocation: 2,
        detection: 0,
      },
      detectionStep: {},
    },
    read: {
      constructed: {
        workflow_definition: 3,
        parameterized_workflow_definition: 1,
        workflow_invocation: 2,
        detection: 2,
      },
      detectionStep: {
        WorkflowDefinitionNode: { calls: 4, computed: 2 },
        WorkflowInvocationNode: { calls: 3, computed: 2 },
      },
    },
    templateDetections: 1,
  });
});

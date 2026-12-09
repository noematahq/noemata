import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { ValidationError } from '@noemata/tinyschema';
import type { AuthoredWorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { TemplateParameterError } from '../templates/template_parameter_error.ts';
import { contextDocument } from '../templates/template_registry.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { workflowDetectionNode } from '../testing/workflow_detection_node.ts';
import { ParameterizedWorkflowDefinitionNode } from './parameterized_workflow_definition_node.ts';
import { resolveWorkflowTemplate } from './resolve_workflow_template.ts';
import { workflowDetectionStep } from './workflow_detection_step.ts';
import { WorkflowInvocationNode } from './workflow_invocation_node.ts';
import { workflowsDocumentKind } from './workflows_document_kind.ts';

const FILE = '@frames/example.templates.json';

const templates = MergedDocument.fromText(
  templatesDocumentKind,
  JSON.stringify({
    templates: {
      workflows: {
        reference: {
          reference: {
            execute: {
              detect: {
                extract: { from: 'logs', where: 'SeverityLevel >= 13', emit: { log: {} } },
              },
            },
          },
        },
        partial: {
          partial: {
            parameters: {
              type: 'object',
              properties: { threshold: { type: 'number', default: 0.05 } },
              additionalProperties: false,
            },
            template: {
              execute: {
                detect: {
                  threshold: {
                    emit: { log: {} },
                    from: 'traces',
                    value: 'EntryErrorRate',
                    alert: {
                      levels: { warning: { above: { '@expr/get_context': 'threshold' } } },
                    },
                  },
                },
              },
            },
          },
        },
        configured: { reference: { enabled: false, execute: { steps: [{ '@expr/literal': 1 }] } } },
        malformed: { partial: { parameters: { type: 'object', properties: {} } } },
      },
    },
  }),
  { path: FILE, cached: testInterning.cached },
);

const SOURCES = [contextDocument(FILE, templates.definition.templates, templates)];

/**
 * Resolves a workflow that uses the template `name` of the templates file
 * with `params`, or with the string shorthand for `null`.
 */
function resolve(name: string, params: Record<string, unknown> | null, validate = true) {
  const ref = `${FILE}#${name}`;
  const authored = {
    title: 'Example',
    enabled: true,
    schedule: { every: '1m' },
    use: params === null ? ref : { ref, params },
  } satisfies AuthoredWorkflowDefinition;
  const document = MergedDocument.fromText(
    workflowsDocumentKind,
    JSON.stringify({ workflows: { example: authored } }),
    { path: '@frames/example.workflows.json', cached: testInterning.cached },
  );
  return resolveWorkflowTemplate(
    authored,
    document.definitionNode.definitions.get('example')!,
    document,
    SOURCES,
    [],
    { validate },
  );
}

describe('resolveWorkflowTemplate', () => {
  test.each([
    ['the string shorthand', null],
    ['the object form', {}],
  ])('%s resolves a reference template to its definition node', (_form, params) => {
    const resolved = resolve('reference', params);
    const template = templates.definition.templates.workflows!.reference!;
    expect({
      node: resolved.node === templates.definitionNode.workflowTemplates.get('reference'),
      execute:
        'reference' in template && resolved.definition.execute === template.reference.execute,
      definition: resolved.definition,
    }).toEqual({
      node: true,
      execute: true,
      definition: {
        title: 'Example',
        enabled: true,
        schedule: { every: '1m' },
        execute: {
          detect: { extract: { from: 'logs', where: 'SeverityLevel >= 13', emit: { log: {} } } },
        },
        template_sources: [],
        template: { ref: `${FILE}#/workflow/reference`, params: {} },
      },
    });
  });

  test('params against a reference template are rejected', () => {
    expect(() => resolve('reference', { threshold: 1 })).toThrow(ValidationError);
  });

  test('string shorthand against a partial template is rejected', () => {
    expect(() => resolve('partial', null)).toThrow(
      new TemplateParameterError(
        `Workflow template "${FILE}#/workflow/partial" accepts parameters; use the object form { ref, params }.`,
      ),
    );
  });

  test.each([
    ['applies defaults', {}, { threshold: 0.05 }],
    ['accepts explicit parameters', { threshold: 0.1 }, { threshold: 0.1 }],
  ])('the object form binds a partial template and %s', (_case, supplied, params) => {
    const resolved = resolve('partial', supplied);
    const { node } = resolved;
    expect({
      template:
        node instanceof WorkflowInvocationNode &&
        node.template === templates.definitionNode.workflowTemplates.get('partial'),
      params: node instanceof WorkflowInvocationNode ? node.params : null,
      record: resolved.definition.template,
    }).toEqual({
      template: true,
      params,
      record: { ref: `${FILE}#/workflow/partial`, params },
    });
  });

  test('two uses of a partial template share its detection node and resolve their own settings', () => {
    const template = templates.definitionNode.workflowTemplates.get('partial');
    const strict = resolve('partial', { threshold: 0.01 }).node;
    const lenient = resolve('partial', { threshold: 0.5 }).node;
    const levels = (node: typeof strict) => {
      const step = workflowDetectionStep(node);
      return step !== null && !('error' in step) && 'resolved' in step.settings
        ? step.settings.resolved
        : null;
    };
    expect({
      parameterized: template instanceof ParameterizedWorkflowDefinitionNode,
      detection:
        workflowDetectionNode(strict) === workflowDetectionNode(lenient) &&
        template instanceof ParameterizedWorkflowDefinitionNode &&
        workflowDetectionNode(strict) === workflowDetectionNode(template.definition),
      strict: levels(strict),
      lenient: levels(lenient),
    }).toMatchObject({
      parameterized: true,
      detection: true,
      strict: { threshold: { alert: { levels: { warning: { above: 0.01 } } } } },
      lenient: { threshold: { alert: { levels: { warning: { above: 0.5 } } } } },
    });
  });

  test('a template that fails the template schema is rejected when the template is validated', () => {
    const invalid = (name: string) =>
      new TemplateParameterError(
        `Workflow template "${FILE}#/workflow/${name}" is invalid in "${FILE}".`,
      );
    expect(() => resolve('configured', null)).toThrow(invalid('configured'));
    expect(resolve('configured', null, false).node).toBe(
      templates.definitionNode.workflowTemplates.get('configured'),
    );
    // A template without a body has no node.
    expect(() => resolve('malformed', {})).toThrow(invalid('malformed'));
    expect(() => resolve('malformed', {}, false)).toThrow(invalid('malformed'));
  });

  test('a ref that names no template is rejected', () => {
    expect(() => resolve('absent', null)).toThrow(
      new TemplateParameterError(`No workflow template "${FILE}#/workflow/absent".`),
    );
  });
});

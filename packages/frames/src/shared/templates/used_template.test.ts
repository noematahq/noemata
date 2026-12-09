import { expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { ValidationError } from '@noemata/tinyschema';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import { connectorsDocumentKind } from '../connectors/connectors_document_kind.ts';
import { resourcesDocumentKind } from '../db/resources/resources_document_kind.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { packFiles } from '../testing/pack_files.ts';
import { workflowsDocumentKind } from '../workflows/workflows_document_kind.ts';
import { TemplateParameterError } from './template_parameter_error.ts';
import { contextDocument } from './template_registry.ts';
import { templatesDocumentKind } from './templates_document_kind.ts';
import { boundUseParameters, usedTemplate } from './used_template.ts';

const PATH = '@frames/logs.resources.json';
const COLUMN = { column: { table: 'logs', expression: { '@expr/get': 'name' } } };

/** A resources document whose entries use its own templates, each with the given `use`. */
function resourcesDocument(
  uses: Record<string, unknown>,
): MergedDocument<'resources_file_definition'> {
  return MergedDocument.fromText(
    resourcesDocumentKind,
    JSON.stringify({
      templates: {
        resources: {
          named: {
            partial: {
              parameters: {
                type: 'object',
                properties: { name: { type: 'string', default: 'Body' } },
                additionalProperties: false,
              },
              template: COLUMN,
            },
          },
          reserved: {
            partial: {
              parameters: { type: 'object', properties: { _reserved: { type: 'string' } } },
              template: COLUMN,
            },
          },
        },
      },
      resources: Object.fromEntries(
        Object.entries(uses).map(([name, use]) => [name, { enabled: true, use }]),
      ),
    }),
    { path: PATH, cached: testInterning.cached },
  );
}

/** The param values that the entry `name` of `document` binds into the template it uses. */
function boundParameters(
  document: MergedDocument<'resources_file_definition'>,
  name: string,
): Record<string, unknown> {
  const { use, template } = usedTemplate(
    document.definitionNode.definitions.get(name)!,
    document,
    [],
    {
      validate: true,
    },
  );
  return boundUseParameters(use, template);
}

it('binds the params of each use over the defaults of the parameter schema', () => {
  const document = resourcesDocument({
    defaulted: { ref: `${PATH}#named` },
    supplied: { ref: `${PATH}#named`, params: { name: 'TraceId' } },
    mistyped: { ref: `${PATH}#named`, params: { name: 1 } },
    unknown: { ref: `${PATH}#named`, params: { other: 'x' } },
    reserved: { ref: `${PATH}#reserved`, params: {} },
  });

  expect({
    defaulted: boundParameters(document, 'defaulted'),
    supplied: boundParameters(document, 'supplied'),
  }).toEqual({ defaulted: { name: 'Body' }, supplied: { name: 'TraceId' } });
  expect(() => boundParameters(document, 'mistyped')).toThrow(ValidationError);
  expect(() => boundParameters(document, 'unknown')).toThrow(ValidationError);
  expect(() => boundParameters(document, 'reserved')).toThrow(TemplateParameterError);
});

it('validates a template and prepares its parameter schema once for all its uses', ({
  onTestFinished,
}) => {
  const accounting = enableNodeAccounting();
  onTestFinished(disableNodeAccounting);
  const document = resourcesDocument({
    first: { ref: `${PATH}#named` },
    second: { ref: `${PATH}#named`, params: { name: 'TraceId' } },
  });

  boundParameters(document, 'first');
  boundParameters(document, 'second');

  expect(
    Object.fromEntries(
      accounting
        .report()
        .methods.filter(({ method }) => ['validTemplate', 'preparedParameters'].includes(method))
        .map(({ className, method, calls, computed }) => [
          `${className}.${method}`,
          { calls, computed },
        ]),
    ),
  ).toEqual({
    'ResourceDefinitionNode.validTemplate': { calls: 2, computed: 1 },
    'ParameterizedResourceDefinitionNode.preparedParameters': { calls: 2, computed: 1 },
  });
});

it('finds and validates every shipped connector and workflow template that a use names', () => {
  const checked = { connector: 0, workflow: 0 };
  const failures: string[] = [];
  const failure = (path: string, name: string, error: unknown) =>
    `${path}#${name}: ${error instanceof Error ? error.message : String(error)}`;
  for (const [path, text] of Object.entries(packFiles())) {
    if (!path.endsWith('.templates.json')) {
      continue;
    }
    const templates = MergedDocument.fromText(templatesDocumentKind, text, {
      path,
      cached: testInterning.cached,
    });
    const sources = [contextDocument(path, templates.definition.templates, templates)];
    const uses = (declared: object | undefined) =>
      Object.fromEntries(
        Object.keys(declared ?? {}).map((name) => [
          name,
          { enabled: true, use: { ref: `${path}#${name}`, params: {} } },
        ]),
      );
    const connectors = MergedDocument.fromText(
      connectorsDocumentKind,
      JSON.stringify({ connectors: uses(templates.definition.templates?.connectors) }),
      { path: '@frames/team.connectors.json', cached: testInterning.cached },
    );
    const workflows = MergedDocument.fromText(
      workflowsDocumentKind,
      JSON.stringify({ workflows: uses(templates.definition.templates?.workflows) }),
      { path: '@frames/team.workflows.json', cached: testInterning.cached },
    );
    for (const entry of connectors.definitionNode.definitions.values()) {
      try {
        usedTemplate(entry, connectors, sources, { validate: true });
        checked.connector++;
      } catch (error) {
        failures.push(failure(path, entry.name, error));
      }
    }
    for (const entry of workflows.definitionNode.definitions.values()) {
      try {
        usedTemplate(entry, workflows, sources, { validate: true });
        checked.workflow++;
      } catch (error) {
        failures.push(failure(path, entry.name, error));
      }
    }
  }

  expect(failures).toEqual([]);
  expect(checked.connector).toBeGreaterThan(0);
  expect(checked.workflow).toBeGreaterThan(0);
});

it('reads a template node from the definition node of its source, whichever file kind it has', () => {
  const providersPath = '@frames/@noemata/providers.templates.json';
  // A caller may load a templates file as a document of the kind it reads.
  const providers = MergedDocument.fromText(connectorsDocumentKind, packFiles()[providersPath]!, {
    path: providersPath,
    cached: testInterning.cached,
  });
  const team = MergedDocument.fromText(
    connectorsDocumentKind,
    JSON.stringify({
      connectors: {
        slack: { enabled: true, use: { ref: `${providersPath}#slack_post_message`, params: {} } },
      },
    }),
    { path: '@frames/team.connectors.json', cached: testInterning.cached },
  );
  const sharedPath = '@frames/shared.templates.json';
  const shared = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({ templates: { resources: { body: { reference: COLUMN } } } }),
    { path: sharedPath, cached: testInterning.cached },
  );
  const resources = MergedDocument.fromText(
    resourcesDocumentKind,
    JSON.stringify({ resources: { body: { enabled: true, use: `${sharedPath}#body` } } }),
    { path: PATH, cached: testInterning.cached },
  );

  expect({
    connector:
      usedTemplate(
        team.definitionNode.definitions.get('slack')!,
        team,
        [contextDocument(providersPath, providers.definition.templates, providers)],
        { validate: true },
      ).template === providers.definitionNode.connectorTemplates.get('slack_post_message'),
    resource:
      usedTemplate(
        resources.definitionNode.definitions.get('body')!,
        resources,
        [contextDocument(sharedPath, shared.definition.templates, shared)],
        { validate: true },
      ).template === shared.definitionNode.resourceTemplates.get('body'),
  }).toEqual({ connector: true, resource: true });

  // A connectors document builds no node for the resource templates its text declares.
  const asConnectors = MergedDocument.fromText(
    connectorsDocumentKind,
    JSON.stringify(shared.definition),
    {
      path: sharedPath,
      cached: testInterning.cached,
    },
  );
  expect(asConnectors.definitionNode.resourceTemplates).toBeUndefined();
  expect(() =>
    usedTemplate(
      resources.definitionNode.definitions.get('body')!,
      resources,
      [contextDocument(sharedPath, shared.definition.templates, asConnectors)],
      { validate: true },
    ),
  ).toThrow(
    new TemplateParameterError(
      `Resource template "${sharedPath}#/resource/body" is invalid in "${sharedPath}".`,
    ),
  );
});

import { describe, it, expect } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { ConnectorTemplateNode } from '../connectors/parameterized_connector_definition_node.ts';
import type { ResourceTemplateNode } from '../db/resources/parameterized_resource_definition_node.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { applyOverlay, templatesOverlay } from '../override/apply_overlay.ts';
import type { WorkflowTemplateNode } from '../workflows/parameterized_workflow_definition_node.ts';
import { ParameterizedDefinitionNode } from './parameterized_definition_node.ts';
import { templatesDocumentKind } from './templates_document_kind.ts';

const PATH = '@frames/test.templates.json';
const OVERRIDES = '@frames/test.templates.overrides.json';

function templatesDocument(text: string, path = PATH) {
  return MergedDocument.fromText(templatesDocumentKind, text, {
    path,
    cached: testInterning.cached,
  });
}

describe('a templates document', () => {
  it('tracks fragment pointers for blocks inside templates', () => {
    const text = `{
  "templates": {
    "blocks": { "primary": { "reference": { "@block/fragment": null } } }
  }
}`;
    const doc = templatesDocument(text);
    const refBlock = (doc.definition.templates.blocks!.primary as { reference: object }).reference;
    const pointer = doc.getPointer(refBlock);
    expect(pointer).toBe('/templates/blocks/primary/reference');
  });

  it('tracks @expr/* fragments the same as blocks', () => {
    const text = `{
  "templates": {
    "expressions": { "calc": { "reference": { "@expr/raw": 1 } } }
  }
}`;
    const doc = templatesDocument(text);
    const refExpr = (doc.definition.templates.expressions!.calc as { reference: object }).reference;
    expect(doc.getPointer(refExpr)).toBe('/templates/expressions/calc/reference');
  });

  it('rewrites relative `./` refs against the file path', () => {
    const text = JSON.stringify({
      templates: {
        blocks: {
          primary: { reference: { '@block/use': './nested.templates.json#x' } },
        },
      },
    });
    const doc = templatesDocument(text, '@frames/services/shared.templates.json');
    const ref = (
      doc.definition.templates.blocks!.primary as unknown as {
        reference: { '@block/use': string };
      }
    ).reference['@block/use'];
    expect(ref).toBe('@frames/services/nested.templates.json#x');
    expect([...doc.refs.templateFiles]).toEqual(['@frames/services/nested.templates.json']);
  });

  it('records source locations for primitive template fields', () => {
    const text = `{
  "templates": {
    "blocks": { "primary": { "reference": { "@block/fragment": null } } }
  }
}`;
    const doc = templatesDocument(text);
    expect(doc.getLocation('/templates')).toBeDefined();
    expect(doc.getLocation('/templates/blocks/primary')).toBeDefined();
  });

  const LOG = { '@expr/log': { message: 'sent' } };
  const PARAMETERS = { type: 'object', properties: { name: { type: 'string' } } };
  const DETECT = { threshold: { from: 'logs', value: 'count()', limit: 5 } };

  /** The resource, connector and workflow template nodes of `document` by name, each as its class and body pointer. */
  function serializeNodes(document: MergedDocument<'templates_file_definition'>) {
    const serialize = (
      nodes: ReadonlyMap<
        string,
        ResourceTemplateNode | ConnectorTemplateNode | WorkflowTemplateNode
      >,
    ) =>
      Object.fromEntries(
        [...nodes].map(([name, node]) => [
          name,
          node instanceof ParameterizedDefinitionNode
            ? { parameterized: node.definition.pointer }
            : { definition: node.pointer },
        ]),
      );
    const { definitionNode } = document;
    return {
      resources: serialize(definitionNode.resourceTemplates),
      connectors: serialize(definitionNode.connectorTemplates),
      workflows: serialize(definitionNode.workflowTemplates),
    };
  }

  it('builds a node for each resource, connector and workflow template when the document parses', () => {
    const doc = templatesDocument(
      JSON.stringify({
        templates: {
          blocks: { primary: { reference: { '@block/fragment': null } } },
          resources: {
            body: { reference: { column: { table: 'logs', expression: 'Body' } } },
            named: {
              partial: {
                parameters: PARAMETERS,
                template: { column: { table: 'logs', expression: { '@expr/get': 'name' } } },
              },
            },
          },
          connectors: {
            log: { reference: { execute: LOG } },
            post: { partial: { parameters: PARAMETERS, template: { execute: LOG } } },
          },
          workflows: {
            errors: { reference: { execute: DETECT } },
            burn: { partial: { parameters: PARAMETERS, template: { execute: DETECT } } },
          },
        },
      }),
    );

    expect(serializeNodes(doc)).toEqual({
      resources: {
        body: { definition: '/templates/resources/body/reference' },
        named: { parameterized: '/templates/resources/named/partial/template' },
      },
      connectors: {
        log: { definition: '/templates/connectors/log/reference' },
        post: { parameterized: '/templates/connectors/post/partial/template' },
      },
      workflows: {
        errors: { definition: '/templates/workflows/errors/reference' },
        burn: { parameterized: '/templates/workflows/burn/partial/template' },
      },
    });
  });

  const BASE = {
    $schema: 'https://noemata.dev/schema/templates.json',
    templates: {
      resources: {
        kept: { reference: { column: { table: 'logs', expression: 'Body' } } },
        replaced: { reference: { column: { table: 'logs', expression: 'TraceId' } } },
      },
      connectors: { kept: { reference: { execute: LOG } } },
      workflows: {
        kept: { reference: { execute: DETECT } },
        replaced: { reference: { execute: DETECT } },
      },
    },
  };
  const OVERRIDE = {
    templates: {
      resources: {
        replaced: { reference: { column: { table: 'logs', expression: 'SpanId' } } },
      },
      connectors: { added: { reference: { execute: LOG } } },
      workflows: { replaced: { reference: { execute: { steps: [{ '@expr/literal': 1 }] } } } },
    },
  };

  it('keeps the base node of each template that an overlay leaves unchanged', () => {
    const base = templatesDocument(JSON.stringify(BASE));
    const merged = applyOverlay(templatesOverlay, base, JSON.stringify(OVERRIDE), OVERRIDES);

    const shared = <N>(nodes: ReadonlyMap<string, N>, inherited: ReadonlyMap<string, N>) =>
      Object.fromEntries([...nodes].map(([name, node]) => [name, node === inherited.get(name)]));
    const nodes = merged.definitionNode;
    const inherited = base.definitionNode;
    expect({
      resources: shared(nodes.resourceTemplates, inherited.resourceTemplates),
      connectors: shared(nodes.connectorTemplates, inherited.connectorTemplates),
      workflows: shared(nodes.workflowTemplates, inherited.workflowTemplates),
      // Only the templates of the base merge: the merged value holds no other root property.
      roots: { base: Object.keys(base.definition), merged: Object.keys(merged.definition) },
    }).toEqual({
      resources: { kept: true, replaced: false },
      connectors: { kept: true, added: false },
      workflows: { kept: true, replaced: false },
      roots: { base: ['$schema', 'templates'], merged: ['templates'] },
    });
  });

  it('builds nodes only for the templates that an overlay changes', () => {
    const base = templatesDocument(JSON.stringify(BASE));
    /** The query node constructions of the overlay's parse and merge, one line per node kind and path. */
    const constructions = (override: unknown) => {
      const accounting = enableNodeAccounting();
      try {
        applyOverlay(templatesOverlay, base, JSON.stringify(override), OVERRIDES);
        return accounting
          .report()
          .totals.map((row) => `${row.kind} ${row.path} ${row.constructions}`)
          .sort();
      } finally {
        disableNodeAccounting();
      }
    };

    expect({
      unchanged: constructions({}),
      oneTemplate: constructions({
        templates: { workflows: { replaced: { reference: { execute: DETECT } } } },
      }),
    }).toEqual({
      unchanged: ['document_definition uncached 1', 'templates_file_definition uncached 1'],
      oneTemplate: [
        'document_definition uncached 1',
        'templates_file_definition uncached 1',
        'workflow_definition uncached 1',
      ],
    });
  });

  it('reads the template files of a merged file from the uses that the merged value holds', () => {
    const use = (file: string) => ({
      reference: { '@block/use': `./${file}.templates.json#card` },
    });
    const base = templatesDocument(
      JSON.stringify({ templates: { blocks: { kept: use('kept'), replaced: use('old') } } }),
    );
    const merged = applyOverlay(
      templatesOverlay,
      base,
      JSON.stringify({ templates: { blocks: { replaced: use('active') } } }),
      OVERRIDES,
    );

    expect({
      base: [...base.refs.templateFiles].sort(),
      merged: [...merged.refs.templateFiles].sort(),
    }).toEqual({
      base: ['@frames/kept.templates.json', '@frames/old.templates.json'],
      merged: ['@frames/active.templates.json', '@frames/kept.templates.json'],
    });
  });

  it('keeps the materialization issue of a base template until an overlay replaces the template', () => {
    const outside = { reference: { '@block/frame': '../../outside' } };
    const base = templatesDocument(
      JSON.stringify({ templates: { blocks: { kept: outside, replaced: outside } } }),
    );
    const merged = applyOverlay(
      templatesOverlay,
      base,
      JSON.stringify({
        templates: { blocks: { replaced: { reference: { '@block/fragment': null } } } },
      }),
      OVERRIDES,
    );

    const issues = (document: MergedDocument) =>
      document.materializationIssues.map(({ kind, pointer }) => `${kind} ${pointer}`);
    expect({ base: issues(base), merged: issues(merged) }).toEqual({
      base: [
        'frame_reference /templates/blocks/kept/reference/@block~1frame',
        'frame_reference /templates/blocks/replaced/reference/@block~1frame',
      ],
      merged: ['frame_reference /templates/blocks/kept/reference/@block~1frame'],
    });
  });
});

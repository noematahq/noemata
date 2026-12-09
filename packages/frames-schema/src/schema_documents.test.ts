import { describe, it, expect } from 'vitest';
import { dbDocument } from '@noemata/sql/sql_document.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { expressionSchema } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { frameDefinitionSchema } from '@noemata/frames-schema/document/frame_definition.ts';
import { pageDefinitionSchema } from '@noemata/frames-schema/document/page_definition.ts';
import { templatesFileDefinitionSchema } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import {
  frameDefinitionOverrideSchema,
  pageDefinitionOverrideSchema,
  templatesFileDefinitionOverrideSchema,
} from '@noemata/frames-schema/override/frame_definition_override.ts';
import {
  blocksDocument,
  frameOverridesDocument,
  framesDocument,
  pageOverridesDocument,
  pagesDocument,
  templatesDocument,
  templatesOverridesDocument,
} from '@noemata/frames-schema/schema_documents.ts';

/** Local references with the same spelling can target different definitions in each document. */
function qualifyLocalReferences(value: unknown, docName: string): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => qualifyLocalReferences(item, docName));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === '$ref' && typeof item === 'string' && item.startsWith('#')
          ? `${docName}${item}`
          : qualifyLocalReferences(item, docName),
      ]),
    );
  }
  return value;
}

describe('schema documents', () => {
  it('keeps shared definitions in their owning documents without duplicating named bodies', () => {
    const db = dbDocument.serialize();
    const blocks = blocksDocument.serialize();
    const { doc: frames } = framesDocument.serializeWithDependencies({
      root: frameDefinitionSchema,
    });
    const { doc: templates } = templatesDocument.serializeWithDependencies({
      root: templatesFileDefinitionSchema,
    });

    // Block/Expression live only in blocks.json; the SQL vocabulary only in db.json.
    expect(blocks.$defs.Block).toBeDefined();
    expect(blocks.$defs.Expression).toBeDefined();
    expect(db.$defs.QueryFragment).toBeDefined();
    expect(blocks.$defs.QueryFragment).toBeUndefined();
    expect(frames.$defs.Block).toBeUndefined();
    expect(frames.$defs.QueryFragment).toBeUndefined();

    // Local generic applications may reuse a name with different bodies.
    const docs = {
      'db.json': db,
      'blocks.json': blocks,
      'templates.json': templates,
      'frame.json': frames,
    };
    const seen = new Map<string, { docName: string; body: unknown }>();
    for (const [docName, doc] of Object.entries(docs)) {
      for (const name of Object.keys(doc.$defs)) {
        const body = qualifyLocalReferences(doc.$defs[name], docName);
        const prior = seen.get(name);
        if (prior) {
          expect(body, `"${name}" duplicates ${prior.docName} in ${docName}`).not.toEqual(
            prior.body,
          );
        }
        seen.set(name, { docName, body });
      }
    }
  });

  it('validates a templates file whose template nests a real block (cross-document $ref)', () => {
    const validator = templatesDocument.toValidator({ root: templatesFileDefinitionSchema });

    // A `reference` template whose body is a genuine Block — resolution of the
    // template's `node` argument must follow the external blocks.json ref.
    expect(
      validator.validate({
        templates: {
          blocks: { primary: { reference: { '@block/fragment': null } } },
        },
      }).valid,
    ).toBe(true);

    // An expression where a block is expected must be rejected.
    expect(
      validator.validate({
        templates: {
          blocks: { primary: { reference: { '@expr/raw': 1 } } },
        },
      }).valid,
    ).toBe(false);
  });

  it('validates a minimal page whose content nests a real block (cross-document $ref)', () => {
    const validator = pagesDocument.toValidator({ root: pageDefinitionSchema });

    expect(validator.validate({ title: 'Test', page: { '@block/fragment': null } }).valid).toBe(
      true,
    );

    // `page` is what a page document is for, so its absence is invalid, and a
    // page names the route it renders, so a missing title is too.
    expect(validator.validate({ title: 'Test' }).valid).toBe(false);
    expect(validator.validate({ page: { '@block/fragment': null } }).valid).toBe(false);
  });

  it('rejects a page or a title written into a frame', () => {
    const validator = framesDocument.toValidator({ root: frameDefinitionSchema });
    const view = { tables: { logs: { table: {} } } };

    expect(validator.validate({ view }).valid).toBe(true);
    // Both the page and the title that names the route belong in the
    // `*.page.json` beside the frame.
    expect(validator.validate({ view, page: { '@block/fragment': null } }).valid).toBe(false);
    expect(validator.validate({ title: 'Test', view }).valid).toBe(false);
  });

  it('emits override documents that cross-reference the base defs, not re-inlined copies', () => {
    const { doc: frameOverride, dependencies } = frameOverridesDocument.serializeWithDependencies({
      root: frameDefinitionOverrideSchema,
    });
    const { doc: pageOverride } = pageOverridesDocument.serializeWithDependencies({
      root: pageDefinitionOverrideSchema,
    });
    const { doc: templatesOverride } = templatesOverridesDocument.serializeWithDependencies({
      root: templatesFileDefinitionOverrideSchema,
    });

    // The frame override owns only its own definitions; the view entry types it
    // reuses stay owned by frame.json (a cross-document `$ref`, not a copy).
    expect(Object.keys(frameOverride.$defs).sort()).toEqual([
      'FrameDefinitionOverride',
      'FrameScopeOverride',
      'ViewDefinitionOverride',
    ]);
    expect(frameOverride.$defs.ViewTableDefinition).toBeUndefined();
    const refs = JSON.stringify(frameOverride);
    expect(refs).toContain('frame.json#/$defs/ViewTableDefinition');
    // A frame carries a view, so its override reaches no block schema; the page
    // override is the one that does.
    expect(refs).not.toContain('blocks.json#/$defs/');
    expect(JSON.stringify(pageOverride)).toContain('blocks.json#/$defs/');

    // Every cross-referenced document is a real emitted target (closure guard).
    const depIds = new Set([...dependencies].map((d) => d.$id));
    expect(depIds.has('frame.json')).toBe(true);
    expect(depIds.has('templates.json')).toBe(false);
    expect(depIds.has('blocks.json')).toBe(false);

    // No override document redefines a base definition name.
    expect(pageOverride.$defs.PageDefinition).toBeUndefined();
    expect(templatesOverride.$defs.TemplatesDefinition).toBeUndefined();
  });

  it('validates a `.local` frame overlay and rejects a base-only field', () => {
    const validator = frameOverridesDocument.toValidator({ root: frameDefinitionOverrideSchema });

    // An override may retune the window and add a view table.
    expect(
      validator.validate({
        settings: { default_timerange: { from: 'now-1h' } },
        view: { tables: { logs: { table: {} } } },
      }).valid,
    ).toBe(true);

    // `scope.params` is a base field deliberately absent from the override (design D5).
    expect(validator.validate({ scope: { params: ['X'] } }).valid).toBe(false);
  });

  it('keeps blockSchema/expressionSchema owned by blocks.json', () => {
    // Sanity: the exported root schemas are the ones blocks.json emits.
    void blockSchema;
    void expressionSchema;
    const blocks = blocksDocument.serialize();
    expect(blocks.$id).toBe('blocks.json');
    expect(Object.keys(blocks).filter((k) => k !== '$id' && k !== '$defs')).toEqual([]);
  });

  it('shares named query clauses and relations across query and operator schemas', () => {
    const { $defs } = blocksDocument.serialize();
    const ref = (name: string) => ({ $ref: `#/$defs/${name}` });
    // A join key holds one target or a non-empty list of targets.
    const targets = (name: string) => ({
      oneOf: [ref(name), { type: 'array', items: ref(name), minItems: 1 }],
    });
    const properties = {
      select: ref('ExpressionQuerySelectClause'),
      where: ref('ExpressionQueryWhereExpression'),
      group_by: ref('ExpressionQueryGroupByClause'),
      order_by: ref('ExpressionQueryOrderByClause'),
      limit: ref('ExpressionQueryLimitClause'),
      inner_join: targets('QueryJoinTarget'),
      left_join: targets('QueryJoinTarget'),
      right_join: targets('QueryJoinTarget'),
      full_join: targets('QueryJoinTarget'),
      cross_join: targets('QueryCrossJoinTarget'),
      with: ref('QueryWithClause'),
    };
    const selectLevel = {
      allOf: expect.arrayContaining([
        expect.objectContaining({ properties: expect.objectContaining(properties) }),
      ]),
    };
    expect({
      query: $defs.ExpressionStructuredQuery,
      operator: $defs.ExpressionStructuredQueryOperator,
    }).toMatchObject({
      query: {
        oneOf: [
          selectLevel,
          {
            properties: {
              with: properties.with,
              order_by: properties.order_by,
              limit: properties.limit,
            },
          },
        ],
      },
      operator: selectLevel,
    });

    for (const name of ['QuerySelectClause', 'QuerySelectItem', 'QueryGroupByClause']) {
      const literal = ref(`Expression${name}Literal`);
      expect({
        slot: $defs[`Expression${name}`],
        values: $defs[`Expression${name}Values`],
      }).toMatchObject({
        slot: { else: literal },
        values: { properties: { '@expr/literal': literal } },
      });
    }
  });
});

import { describe, it, expect } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { FrameValidationError } from './frame_store_errors.ts';
import { validateTemplatesFile } from './validate_templates_file.ts';

function docOf(value: unknown): MergedDocument<'templates_file_definition'> {
  return MergedDocument.fromText(templatesDocumentKind, JSON.stringify(value, null, 2), {
    path: '@frames/shared.templates.json',
    cached: testInterning.cached,
  });
}

function issuesFor(value: unknown): { kind: string; pointer: string; message: string }[] {
  try {
    validateTemplatesFile(docOf(value), 'shared.templates.json');
  } catch (error) {
    if (FrameValidationError.is(error)) {
      return error.issues.map((issue) => ({
        kind: issue.kind,
        pointer: issue.pointer,
        message: issue.message,
      }));
    }
    throw error;
  }
  return [];
}

describe('validateTemplatesFile', () => {
  it('accepts a minimal valid file', () => {
    expect(
      issuesFor({
        templates: {
          blocks: { primary: { reference: { '@block/fragment': null } } },
        },
      }),
    ).toEqual([]);
  });

  it('accepts a file with multiple templates of different kinds', () => {
    expect(
      issuesFor({
        templates: {
          blocks: { a: { reference: { '@block/fragment': null } } },
          expressions: {
            b: { reference: { '@expr/raw': 1 } },
            parse: { reference: { '@expr/json_parse': {} } },
            configured: { reference: { '@expr/json_parse': { from: { '@expr/literal': '1' } } } },
          },
        },
      }),
    ).toEqual([]);
  });

  it('accepts a query template with a nested-query CTE', () => {
    expect(
      issuesFor({
        templates: {
          expressions: {
            top_processes: {
              reference: {
                '@expr/query': {
                  with: {
                    pids: {
                      cte: { '@expr/query': { select: { as: { pid: 'pid' } }, from: 'processes' } },
                    },
                  },
                  from: 'pids',
                  select: { as: { count: 'count()' } },
                },
              },
            },
          },
        },
      }),
    ).toEqual([]);
  });

  it('accepts a block and an expression template sharing a name', () => {
    expect(
      issuesFor({
        templates: {
          blocks: { shared: { reference: { '@block/fragment': null } } },
          expressions: { shared: { reference: { '@expr/raw': 1 } } },
        },
      }),
    ).toEqual([]);
  });

  it('rejects a non-object root', () => {
    const result = issuesFor([]);
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((issue) => issue.kind === 'schema')).toBe(true);
  });

  it('rejects a missing templates field', () => {
    const result = issuesFor({});
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((issue) => issue.kind === 'schema')).toBe(true);
  });

  it('rejects extra top-level keys', () => {
    const result = issuesFor({ templates: {}, extra: 1 });
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((issue) => issue.kind === 'schema')).toBe(true);
  });

  it('rejects a non-object templates field', () => {
    const result = issuesFor({ templates: 'not an object' });
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((issue) => issue.kind === 'schema')).toBe(true);
  });

  it('rejects an unknown key under templates', () => {
    const result = issuesFor({ templates: { wrong: {} } });
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((issue) => issue.kind === 'schema')).toBe(true);
  });

  it('rejects a template with a malformed block reference', () => {
    const result = issuesFor({
      templates: {
        blocks: { primary: { reference: { not_a_block: true } } },
      },
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((issue) => issue.kind === 'schema')).toBe(true);
  });

  it('rejects a macro template', () => {
    // Never implemented — `useTemplate` threw on one — so the schema no longer
    // offers the shape. A template is a `reference` or a `partial`.
    const result = issuesFor({
      templates: {
        blocks: {
          m: {
            macro: {
              parameters: { type: 'object', properties: {} },
              template: { '@block/text': { text: 'unused' } },
            },
          },
        },
      },
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((issue) => issue.kind === 'schema')).toBe(true);
  });

  it('carries the file id on the thrown error', () => {
    try {
      validateTemplatesFile(docOf({ templates: 'bad' }), 'shared.templates.json');
      throw new Error('expected to throw');
    } catch (error) {
      expect(FrameValidationError.is(error)).toBe(true);
      expect((error as FrameValidationError).id).toBe('shared.templates.json');
    }
  });
});

import { describe, it, expect } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { pageDocumentKind } from '../document/page_document_kind.ts';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { validatePageDefinition } from './validate_page_definition.ts';
import { FrameValidationError } from './frame_store_errors.ts';
import { validateFrameDefinition } from './validate_frame_definition.ts';

const emptyPage: Block = { '@block/fragment': null };

function valid(overrides: Partial<FrameDefinition> = {}): FrameDefinition {
  return {
    view: { tables: {} },
    ...overrides,
  };
}

function documentOf(definition: unknown): MergedDocument<'frame_definition'> {
  return MergedDocument.fromText(frameDocumentKind, JSON.stringify(definition, null, 2), {
    path: '@frames/test.frame.json',
    cached: testInterning.cached,
  });
}

function issuesFor(definition: unknown): { kind: string; pointer: string; message: string }[] {
  try {
    validateFrameDefinition(documentOf(definition), 'frame');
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

describe('validateFrameDefinition', () => {
  describe('schema', () => {
    it('accepts a minimal valid definition', () => {
      expect(issuesFor(valid())).toEqual([]);
    });

    it('rejects a missing view', () => {
      const result = issuesFor({ scope: {} });
      expect(result.length).toBeGreaterThan(0);
      expect(result.every((issue) => issue.kind === 'schema')).toBe(true);
    });

    it('rejects a page written into a frame', () => {
      // A page lives in the `*.page.json` beside the frame.
      const result = issuesFor(valid({ page: emptyPage } as unknown as Partial<FrameDefinition>));
      expect(result.length).toBeGreaterThan(0);
      expect(result[0]!.kind).toBe('schema');
    });

    it('rejects a param column that is not a string', () => {
      const result = issuesFor(
        valid({
          scope: { params: { ServiceName: 42 as unknown as string } },
        }),
      );
      expect(result.length).toBeGreaterThan(0);
      expect(result.every((issue) => issue.kind === 'schema')).toBe(true);
    });

    it('rejects templates in a frame', () => {
      const issues = issuesFor({ view: { tables: {} }, templates: {} });
      expect(issues.map(({ kind }) => kind)).toEqual(['schema']);
    });

    it('rejects a frame whose template has a malformed block reference', () => {
      const result = issuesFor({
        title: 't',
        view: { tables: {} },
        page: emptyPage,
        templates: {
          blocks: { primary: { reference: { not_a_block: true } } },
        },
      });
      expect(result.length).toBeGreaterThan(0);
      expect(result.every((issue) => issue.kind === 'schema')).toBe(true);
    });
  });

  describe('scope', () => {
    it('accepts a list, a column map, or a list mixing names and maps', () => {
      expect(
        [
          ['HostName'],
          { Database: 'database' },
          ['HostName', { Namespace: 'k8s_namespace', ServiceName: 'service_name' }],
        ].map((params) =>
          issuesFor(
            valid({
              scope: { params, where: 'has(mapValues(ResourceAttributes), {HostName:String})' },
            }),
          ),
        ),
      ).toEqual([[], [], []]);
    });

    it('rejects an empty param column', () => {
      const result = issuesFor(valid({ scope: { params: { ServiceName: '' } } }));
      expect(result.map(({ kind, pointer }) => ({ kind, pointer }))).toEqual([
        { kind: 'schema', pointer: '/scope/params/ServiceName' },
      ]);
    });

    it('rejects an unknown scope field', () => {
      const result = issuesFor(
        valid({ scope: { columns: {} } as unknown as FrameDefinition['scope'] }),
      );
      expect(result.length).toBeGreaterThan(0);
      expect(result.every((issue) => issue.kind === 'schema')).toBe(true);
    });
  });

  describe('error messages', () => {
    it('embeds a source snippet when the pointer resolves to a fragment-keyed node', () => {
      const document = MergedDocument.fromText(
        pageDocumentKind,
        JSON.stringify(
          {
            title: 'Test',
            page: { '@block/fragment': null },
            templates: { blocks: { card: { '@block/unknown_kind': null } } },
          },
          null,
          2,
        ),
        { path: '@frames/test.page.json', cached: testInterning.cached },
      );

      let captured: FrameValidationError | null = null;
      try {
        validatePageDefinition(document, 'page');
      } catch (error) {
        if (FrameValidationError.is(error)) {
          captured = error;
        } else {
          throw error;
        }
      }

      expect(captured).not.toBeNull();
      expect(
        captured!.issues.map(({ pointer, line, snippet }) => ({ pointer, line, snippet })),
      ).toEqual([
        {
          pointer: '/templates/blocks/card/@block~1unknown_kind',
          line: 9,
          snippet: [
            '   7 |     "blocks": {',
            '   8 |       "card": {',
            '>  9 |         "@block/unknown_kind": null',
            '  10 |       }',
            '  11 |     }',
          ].join('\n'),
        },
      ]);
    });

    it('embeds a snippet for non-fragment pointers (scope params, primitive fields)', () => {
      const document = documentOf(valid({ scope: { params: { ServiceName: '' } } }));

      let captured: FrameValidationError | null = null;
      try {
        validateFrameDefinition(document, 'frame');
      } catch (error) {
        if (FrameValidationError.is(error)) {
          captured = error;
        } else {
          throw error;
        }
      }

      expect(captured).not.toBeNull();
      expect(captured!.message).toContain('/scope/params/ServiceName');
      expect(captured!.message).toMatch(/^>\s*\d+\s*\|/m);
    });
  });
});

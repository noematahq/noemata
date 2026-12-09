import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { pageDefinitionOverrideSchema } from '@noemata/frames-schema/override/frame_definition_override.ts';
import { normalizePageContent } from '@noemata/frames/shared/document/page_definition.ts';
import { FrameValidationError } from '../store/frame_store_errors.ts';
import { validatePageDefinition } from '../store/validate_page_definition.ts';
import { pageDocumentKind } from './page_document_kind.ts';
import { MergedDocument } from './merged_document.ts';

describe('normalizePageContent', () => {
  it('renders an empty fragment when the route has no page document', () => {
    // `[]`, not `null`: a host passes this as an `@block/frame`'s `block`, and
    // `extractWithBlock` skips a key whose value is null.
    expect(normalizePageContent(undefined)).toEqual({ '@block/fragment': [] });
  });

  it('returns an explicit @block/page block as-is', () => {
    const page = { '@block/page': { title: 'Overview', block: { '@block/text': 'hi' } } };
    expect(normalizePageContent(page)).toBe(page);
  });

  it('wraps a bare page input (with explicit block + props) in @block/page', () => {
    const input = { padding: 'lg' as const, block: { '@block/text': 'hi' } };
    expect(normalizePageContent(input)).toEqual({ '@block/page': input });
  });

  it('wraps an inline child block in @block/page (always wrapped, no raw passthrough)', () => {
    const input = { '@block/text': 'hi' };
    expect(normalizePageContent(input)).toEqual({ '@block/page': input });
  });
});

function validate(definition: unknown): string[] {
  const document = MergedDocument.fromText(pageDocumentKind, JSON.stringify(definition), {
    path: '@frames/hub/index.page.json',
    cached: testInterning.cached,
  });
  try {
    validatePageDefinition(document, 'hub');
    return [];
  } catch (error) {
    return FrameValidationError.is(error) ? error.issues.map((issue) => issue.pointer) : ['throw'];
  }
}

/**
 * `PageSection` composes `title` with a flattened block variant under
 * `unevaluatedProperties: false`, so an inline `@block/*` key beside `title` is
 * the case a wrong composition silently rejects.
 */
describe('routes schema', () => {
  it('accepts a section declaring its block inline', () => {
    expect(
      validate({
        title: 'Hub',
        routes: {
          default: 'cpu',
          children: { cpu: { title: 'CPU', '@block/use': './cpu.templates.json#/block/body' } },
        },
        page: { '@block/outlet': {} },
      }),
    ).toEqual([]);
  });

  it('accepts a section declaring its block under `block`', () => {
    expect(
      validate({
        title: 'Hub',
        routes: { children: { cpu: { title: 'CPU', block: { '@block/text': 'hi' } } } },
        page: { '@block/outlet': {} },
      }),
    ).toEqual([]);
  });

  it('rejects a section with no block', () => {
    expect(
      validate({
        title: 'Hub',
        routes: { children: { cpu: { title: 'CPU' } } },
        page: { '@block/outlet': {} },
      }),
    ).not.toEqual([]);
  });

  it('rejects a section key that is not a route segment', () => {
    expect(
      validate({
        title: 'Hub',
        routes: { children: { 'mcp/servers': { title: 'MCP', '@block/text': 'hi' } } },
        page: { '@block/outlet': {} },
      }),
    ).not.toEqual([]);
  });

  it('rejects an overlay section key that is not a route segment', () => {
    const validator = createValidatorFromSchema(pageDefinitionOverrideSchema, {
      $id: 'PageDefinitionOverride',
    });
    const isValid = (value: unknown) => validator.validate(value).valid;
    expect(
      isValid({ routes: { children: { 'mcp/servers': { title: 'MCP', '@block/text': 'hi' } } } }),
    ).toBe(false);
    expect(
      isValid({ routes: { children: { servers: { title: 'MCP', '@block/text': 'hi' } } } }),
    ).toBe(true);
  });
});

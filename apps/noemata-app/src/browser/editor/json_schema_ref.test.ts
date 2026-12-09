import { describe, expect, it } from 'vitest';
import { extractSchemaRef, resolveRelativeSchemaUri } from './json_schema_ref.ts';

describe('extractSchemaRef', () => {
  it('reads the top-level $schema', () => {
    expect(extractSchemaRef('{"$schema":"../../.data/schemas/frame.json","title":"a"}')).toBe(
      '../../.data/schemas/frame.json',
    );
  });

  it('returns undefined when no $schema is present', () => {
    expect(extractSchemaRef('{"title":"a"}')).toBeUndefined();
  });

  it('ignores a nested $schema', () => {
    expect(extractSchemaRef('{"a":{"$schema":"nested"},"title":"x"}')).toBeUndefined();
  });

  it('tolerates comments and trailing commas (jsonc)', () => {
    expect(extractSchemaRef('{\n  // a comment\n  "$schema": "f.json",\n}')).toBe('f.json');
  });

  it('returns undefined for non-JSON input', () => {
    expect(extractSchemaRef('not json at all')).toBeUndefined();
  });
});

describe('resolveRelativeSchemaUri', () => {
  it('normalizes ../ against the model URI, clamping at the authority root', () => {
    expect(
      resolveRelativeSchemaUri('inmemory://model/editor_1.json', '../../.data/schemas/frame.json'),
    ).toBe('inmemory://model/.data/schemas/frame.json');
  });

  it('is depth-independent — deeper refs clamp to the same id', () => {
    expect(
      resolveRelativeSchemaUri(
        'inmemory://model/editor_1.json',
        '../../../../.data/schemas/frame.json',
      ),
    ).toBe('inmemory://model/.data/schemas/frame.json');
  });

  it('resolves a sibling reference', () => {
    expect(resolveRelativeSchemaUri('inmemory://model/editor_1.json', './schema.json')).toBe(
      'inmemory://model/schema.json',
    );
  });

  it('returns undefined for an absolute URL reference', () => {
    expect(
      resolveRelativeSchemaUri('inmemory://model/editor_1.json', 'https://example.com/s.json'),
    ).toBeUndefined();
  });

  it('returns undefined for a root-absolute reference', () => {
    expect(resolveRelativeSchemaUri('inmemory://model/editor_1.json', '/abs.json')).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import { parseFrontmatter, serializeFrontmatter, stripFrontmatter } from './frontmatter.ts';

describe('parseFrontmatter', () => {
  it('parses the leading YAML block and returns the body', () => {
    expect(parseFrontmatter("---\ntitle: 'Hello'\ndescription: World\n---\n\n# Body")).toEqual({
      data: { title: 'Hello', description: 'World' },
      body: '# Body',
    });
  });

  it('treats a document with no frontmatter as all body', () => {
    expect(parseFrontmatter('# Title\n\nProse.')).toEqual({ data: {}, body: '# Title\n\nProse.' });
  });

  it('only strips frontmatter at the very start', () => {
    const text = '# Title\n\n---\nnot: frontmatter\n---';
    expect(parseFrontmatter(text)).toEqual({ data: {}, body: text });
  });

  it('tolerates CRLF and trailing spaces on the fence lines', () => {
    expect(parseFrontmatter('--- \r\ntitle: T\r\n--- \r\nbody')).toEqual({
      data: { title: 'T' },
      body: 'body',
    });
  });

  it('falls back to an empty data object on malformed YAML', () => {
    expect(parseFrontmatter('---\n: : :\n---\n\nbody')).toEqual({ data: {}, body: 'body' });
  });
});

describe('serializeFrontmatter', () => {
  it('double-quotes string values and round-trips', () => {
    const data = { title: 'metrics: p99 "spikes"', updated: '2026-06-22T10:00:00.000Z' };
    const text = serializeFrontmatter(data, 'body');
    expect(text).toBe(
      '---\ntitle: "metrics: p99 \\"spikes\\""\nupdated: "2026-06-22T10:00:00.000Z"\n---\n\nbody',
    );
    expect(parseFrontmatter(text)).toEqual({ data, body: 'body' });
  });

  it('emits just the body when there are no keys', () => {
    expect(serializeFrontmatter({}, 'body')).toBe('body');
  });
});

describe('stripFrontmatter', () => {
  it('returns the body, dropping the frontmatter', () => {
    expect(stripFrontmatter('---\ntitle: T\n---\n\n# Body')).toBe('# Body');
  });

  it('leaves a frontmatter-free document untouched', () => {
    expect(stripFrontmatter('# Title\n\nProse.')).toBe('# Title\n\nProse.');
  });
});

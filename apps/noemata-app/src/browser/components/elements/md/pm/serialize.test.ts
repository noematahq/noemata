import { describe, expect, it } from 'vitest';
import { mdSchema } from './extensions.ts';
import { NOTEBOOK_BLOCK } from './constants.ts';
import { parseMarkdownToDoc } from './parse.ts';
import {
  serializeDocToMarkdown,
  serializeDocToRunMarkdown,
  serializeRunSignature,
} from './serialize.ts';

/** Re-parsing the serialized output must yield the same document. */
function roundTrips(markdown: string): boolean {
  const doc = parseMarkdownToDoc(mdSchema, markdown, { cells: true });
  const reparsed = parseMarkdownToDoc(mdSchema, serializeDocToMarkdown(doc), { cells: true });
  return JSON.stringify(reparsed.toJSON()) === JSON.stringify(doc.toJSON());
}

describe('serializeDocToMarkdown', () => {
  it('round-trips prose, inline marks, lists, and code blocks', () => {
    const markdown = [
      '# Heading',
      '',
      'A paragraph with **bold**, *italic*, ~~strike~~, `code`, and a [link](https://example.com).',
      '',
      '- one',
      '- two',
      '',
      '1. first',
      '2. second',
      '',
      '> a quote',
      '',
      '```js',
      'const x = 1;',
      '```',
      '',
    ].join('\n');
    expect(roundTrips(markdown)).toBe(true);
  });

  it('preserves an embedded ```sql fence as a cell', () => {
    const markdown = [
      'Intro.',
      '',
      '```sql',
      'SELECT count() FROM spans',
      '```',
      '',
      'Outro.',
    ].join('\n');
    const doc = parseMarkdownToDoc(mdSchema, markdown, { cells: true });
    const out = serializeDocToMarkdown(doc);
    expect(out).toContain('```sql\nSELECT count() FROM spans\n```');
    expect(roundTrips(markdown)).toBe(true);
  });

  it('round-trips a ```sql fence with frame/time metadata', () => {
    const markdown = [
      '```sql title="Errors" frame="services/checkout" from="A" to="B"',
      'SELECT count() FROM spans',
      '```',
    ].join('\n');
    const doc = parseMarkdownToDoc(mdSchema, markdown, { cells: true });
    const out = serializeDocToMarkdown(doc);
    expect(out).toContain('```sql title="Errors" frame="services/checkout" from="A" to="B"\n');
    expect(roundTrips(markdown)).toBe(true);
  });

  it('preserves an embedded ```block fence and its source', () => {
    const markdown = [
      'Intro.',
      '',
      '```block',
      '{"@block/stat":{"value":42}}',
      '```',
      '',
      'Outro.',
    ].join('\n');
    const doc = parseMarkdownToDoc(mdSchema, markdown, { cells: true });
    const out = serializeDocToMarkdown(doc);
    expect(out).toContain('```block\n{"@block/stat":{"value":42}}\n```');
    expect(roundTrips(markdown)).toBe(true);
  });

  it('renders a GFM table and round-trips it', () => {
    const markdown = [
      '| Metric | Value |',
      '| --- | --- |',
      '| Queries fired | 47 |',
      '| Rows read | 123 M (≈ 27× the window) |',
      '',
    ].join('\n');
    const doc = parseMarkdownToDoc(mdSchema, markdown, { cells: true });
    expect(doc.firstChild?.type.name).toBe('table');
    const out = serializeDocToMarkdown(doc);
    expect(out).toContain('| Metric | Value |');
    expect(out).toContain('| --- | --- |');
    expect(out).toContain('| Queries fired | 47 |');
    expect(roundTrips(markdown)).toBe(true);
  });

  it('preserves column alignment and inline marks in cells', () => {
    const markdown = [
      '| Left | Center | Right |',
      '| :--- | :---: | ---: |',
      '| **bold** | `code` | [link](https://example.com) |',
      '',
    ].join('\n');
    expect(roundTrips(markdown)).toBe(true);
  });

  it('round-trips a ```block fence with title/frame/time metadata', () => {
    const markdown = [
      '```block title="Errors" frame="services/checkout" from="A" to="B"',
      '{"@block/stat":{"value":42}}',
      '```',
    ].join('\n');
    const doc = parseMarkdownToDoc(mdSchema, markdown, { cells: true });
    const out = serializeDocToMarkdown(doc);
    expect(out).toContain('```block title="Errors" frame="services/checkout" from="A" to="B"\n');
    expect(roundTrips(markdown)).toBe(true);
  });

  it('parse seeds ranSource to the on-disk source', () => {
    const doc = parseMarkdownToDoc(mdSchema, '```block\n{"@block/stat":{"value":1}}\n```', {
      cells: true,
    });
    expect(doc.firstChild?.attrs.ranSource).toBe('{"@block/stat":{"value":1}}');
  });
});

describe('serializeDocToRunMarkdown', () => {
  /** A doc holding one cell whose live `source` and last-run `ranSource` differ. */
  function docWithUnrunEdit() {
    const cell = mdSchema.nodes[NOTEBOOK_BLOCK].create({
      source: '{"@block/stat":{"value":2}}', // live (edited, not run)
      ranSource: '{"@block/stat":{"value":1}}', // last run
      lang: 'block',
      frame: 'services/checkout',
    });
    return mdSchema.node('doc', null, [cell]);
  }

  it('saves the live source but renders the last-run source', () => {
    const doc = docWithUnrunEdit();
    expect(serializeDocToMarkdown(doc)).toContain('{"@block/stat":{"value":2}}');
    expect(serializeDocToRunMarkdown(doc)).toContain('{"@block/stat":{"value":1}}');
  });

  it('keeps fence metadata identical in both bodies (only the body differs)', () => {
    const doc = docWithUnrunEdit();
    const fence = '```block frame="services/checkout"\n';
    expect(serializeDocToMarkdown(doc)).toContain(fence);
    expect(serializeDocToRunMarkdown(doc)).toContain(fence);
  });

  it('falls back to source when a cell has no ranSource', () => {
    const cell = mdSchema.nodes[NOTEBOOK_BLOCK].create({
      source: '{"@block/stat":{"value":3}}',
      lang: 'block',
    });
    const doc = mdSchema.node('doc', null, [cell]);
    expect(serializeDocToRunMarkdown(doc)).toContain('{"@block/stat":{"value":3}}');
  });
});

describe('serializeRunSignature', () => {
  /** A one-cell doc with the given cell attrs, after some leading prose. */
  function docWith(attrs: Record<string, unknown>, prose = 'Intro.') {
    const cell = mdSchema.nodes[NOTEBOOK_BLOCK].create({ lang: 'block', ...attrs });
    const paragraph = mdSchema.node('paragraph', null, prose ? [mdSchema.text(prose)] : []);
    return mdSchema.node('doc', null, [paragraph, cell]);
  }

  const RAN = '{"@block/stat":{"value":1}}';

  it('is stable when only the prose changes (the gated, no-re-run case)', () => {
    const a = docWith({ source: RAN, ranSource: RAN }, 'Intro about the cell.');
    const b = docWith({ source: RAN, ranSource: RAN }, 'A completely different and longer intro.');
    expect(serializeRunSignature(a)).toBe(serializeRunSignature(b));
  });

  it('is stable when a cell has unrun source edits (typing in the source editor)', () => {
    const a = docWith({ source: RAN, ranSource: RAN });
    const b = docWith({ source: '{"@block/stat":{"value":999}}', ranSource: RAN });
    expect(serializeRunSignature(a)).toBe(serializeRunSignature(b));
  });

  it('changes when a cell is run (ranSource advances)', () => {
    const a = docWith({ source: RAN, ranSource: RAN });
    const ran2 = '{"@block/stat":{"value":2}}';
    const b = docWith({ source: ran2, ranSource: ran2 });
    expect(serializeRunSignature(a)).not.toBe(serializeRunSignature(b));
  });

  it('changes when a fence binding (frame/from/to) changes', () => {
    const a = docWith({ source: RAN, ranSource: RAN, frame: 'services/checkout' });
    const b = docWith({ source: RAN, ranSource: RAN, frame: 'services/cart' });
    expect(serializeRunSignature(a)).not.toBe(serializeRunSignature(b));
  });

  it('changes when a cell is added or removed', () => {
    const one = docWith({ source: RAN, ranSource: RAN });
    const extra = mdSchema.nodes[NOTEBOOK_BLOCK].create({
      lang: 'block',
      source: RAN,
      ranSource: RAN,
    });
    const two = mdSchema.node('doc', null, [...one.content.content, extra]);
    expect(serializeRunSignature(one)).not.toBe(serializeRunSignature(two));
  });
});

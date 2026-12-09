import { describe, expect, it } from 'vitest';
import {
  parseNotebook,
  notebookName,
  notebookPath,
  serializeNotebook,
} from './notebook_storage.ts';

describe('notebook_storage', () => {
  it('round-trips a titled notebook through serialize/parse', () => {
    const content = { title: 'Incident timeline', body: '# Notes\n\nhello\n' };
    const text = serializeNotebook(content);
    expect(text).toBe('---\ntitle: "Incident timeline"\n---\n\n# Notes\n\nhello\n');
    expect(parseNotebook(text)).toEqual(content);
  });

  it('writes no frontmatter for an untitled notebook', () => {
    const text = serializeNotebook({ title: '', body: 'just body' });
    expect(text).toBe('just body');
    expect(parseNotebook(text)).toEqual({ title: '', body: 'just body' });
  });

  it('parses plain Markdown as an untitled body', () => {
    expect(parseNotebook('# Heading\n\nbody')).toEqual({ title: '', body: '# Heading\n\nbody' });
  });

  it('unwraps single-quoted frontmatter titles (YAML)', () => {
    expect(parseNotebook("---\ntitle: 'test'\n---\n\nbody")).toEqual({
      title: 'test',
      body: 'body',
    });
    expect(parseNotebook("---\ntitle: 'it''s here'\n---\n\nbody")).toEqual({
      title: "it's here",
      body: 'body',
    });
  });

  it('reads an unquoted frontmatter title verbatim', () => {
    expect(parseNotebook('---\ntitle: plain words\n---\n\nbody')).toEqual({
      title: 'plain words',
      body: 'body',
    });
  });

  it('round-trips titles with characters that need quoting', () => {
    const content = { title: 'metrics: p99 "spikes"', body: 'x' };
    expect(parseNotebook(serializeNotebook(content))).toEqual(content);
  });

  it('round-trips the updated timestamp alongside the title', () => {
    const content = { title: 'T', body: 'b\n', updated: '2026-06-22T10:00:00.000Z' };
    expect(parseNotebook(serializeNotebook(content))).toEqual(content);
  });

  it('writes updated-only frontmatter when untitled', () => {
    const content = { title: '', body: 'b', updated: '2026-06-22T10:00:00.000Z' };
    expect(serializeNotebook(content)).toBe('---\nupdated: "2026-06-22T10:00:00.000Z"\n---\n\nb');
    expect(parseNotebook(serializeNotebook(content))).toEqual(content);
  });

  it('derives the path and slug', () => {
    expect(notebookPath('thirsty-hoover-7a12e0')).toBe(
      '.local/notebooks/thirsty-hoover-7a12e0/index.md',
    );
    expect(notebookName('.local/notebooks/thirsty-hoover-7a12e0/index.md')).toBe(
      'thirsty-hoover-7a12e0',
    );
  });
});

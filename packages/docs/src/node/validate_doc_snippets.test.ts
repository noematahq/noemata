import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { docsContentDir } from './docs_content_dir.ts';
import {
  classifySnippet,
  extractJsonSnippets,
  formatSnippetIssues,
  validateMarkdownFile,
  validateMarkdownSnippets,
} from './validate_doc_snippets.ts';

describe('extractJsonSnippets', () => {
  it('extracts json fences with their line and parsed info-string attributes', () => {
    const markdown = [
      'Intro.',
      '',
      '```json',
      '{ "@expr/state": "x" }',
      '```',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      '```json no-validate',
      '{ "title": "partial" }',
      '```',
    ].join('\n');

    expect(extractJsonSnippets(markdown)).toEqual([
      { line: 3, source: '{ "@expr/state": "x" }', meta: {} },
      { line: 11, source: '{ "title": "partial" }', meta: { validate: false } },
    ]);
  });
});

describe('classifySnippet', () => {
  it('classifies nodes by shape and skips non-nodes', () => {
    const cases: Array<[unknown, ReturnType<typeof classifySnippet>]> = [
      [{ '@block/stat': {} }, 'block'],
      [{ '@expr/query': 'SELECT 1' }, 'expression'],
      [{ title: 'Page', page: {} }, 'page'],
      // `view` is a frame's only required field, so carrying one is enough.
      [{ view: { tables: {} } }, 'frame'],
      [{ title: { '@expr/state': 'x' } }, undefined],
      [{ '@block/stat': {}, extra: 1 }, undefined],
      ['a string', undefined],
      [[1, 2, 3], undefined],
    ];
    expect(cases.map(([value]) => classifySnippet(value))).toEqual(cases.map(([, kind]) => kind));
  });
});

describe('validateMarkdownSnippets', () => {
  it('reports schema violations against the real block schema', () => {
    const markdown = ['```json', '{ "@block/stat": { "title": "no value" } }', '```'].join('\n');
    const report = validateMarkdownSnippets(markdown);
    expect(report.checked).toBe(1);
    expect(report.issues).toHaveLength(1);
    expect(report.issues[0]).toMatchObject({ line: 1 });
    expect(report.issues[0].message).toContain('value');
  });

  it('accepts a well-formed block', () => {
    const markdown = [
      '```json',
      '{ "@block/stat": { "title": "Errors", "value": { "@expr/query": "SELECT 1" } } }',
      '```',
    ].join('\n');
    expect(validateMarkdownSnippets(markdown)).toEqual({ checked: 1, skipped: 0, issues: [] });
  });

  it('validates standalone expressions and operators, including effects', () => {
    const standalone = { '@expr/assert': { from: 'response', error: 'message' } };
    const operator = { '@expr/assert': { error: 'message' } };
    const report = (schema: string, value: unknown) =>
      validateMarkdownSnippets(['```json ' + schema, JSON.stringify(value), '```'].join('\n'));
    expect({
      standalone: report('schema=expression', standalone).issues.length,
      operator: report('schema=operator', operator).issues.length,
      missingSource: report('schema=expression', operator).issues.length > 0,
      operatorWithSource: report('schema=operator', standalone).issues.length,
      inferredExpression: report('', standalone).issues.length,
      expressionOnly: report('schema=expression', { '@expr/get': 'value' }).issues.length,
      expressionInOperatorPosition:
        report('schema=operator', { '@expr/get': 'value' }).issues.length > 0,
      effectInBlock: report('', { '@block/text': { text: standalone } }).issues.length > 0,
    }).toEqual({
      standalone: 0,
      operator: 0,
      missingSource: true,
      operatorWithSource: 0,
      inferredExpression: 0,
      expressionOnly: 0,
      expressionInOperatorPosition: true,
      effectInBlock: true,
    });
  });

  it('skips opted-out and unclassifiable snippets', () => {
    const markdown = [
      '```json no-validate',
      '{ "@block/stat": { "bogus": true } }',
      '```',
      '',
      '```json',
      '{ "title": "just a fragment" }',
      '```',
    ].join('\n');
    expect(validateMarkdownSnippets(markdown)).toEqual({ checked: 0, skipped: 2, issues: [] });
  });

  it('reports invalid JSON', () => {
    const markdown = ['```json', '{ not json }', '```'].join('\n');
    const report = validateMarkdownSnippets(markdown);
    expect(report.issues).toHaveLength(1);
    expect(report.issues[0].message).toContain('Invalid JSON');
  });
});

describe('docs content', () => {
  const docsDir = path.join(docsContentDir, 'docs');
  const files = readdirSync(docsDir, { recursive: true, encoding: 'utf8' })
    .filter((entry) => entry.endsWith('.md'))
    .map((entry) => path.join(docsDir, entry));

  it('every @block/@expr/frame JSON snippet validates against its schema', () => {
    const reports = files.map(validateMarkdownFile);
    expect(formatSnippetIssues(reports)).toBe('');
    // Guard against a silent extraction regression that would validate nothing.
    expect(reports.reduce((sum, report) => sum + report.checked, 0)).toBeGreaterThan(0);
  });
});

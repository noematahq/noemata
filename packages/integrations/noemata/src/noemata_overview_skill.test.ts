import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  formatSnippetIssues,
  validateMarkdownFile,
} from '@noemata/docs/node/validate_doc_snippets.ts';

const skillFile = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../skills/noemata-overview/SKILL.md',
);

describe('noemata-overview SKILL.md', () => {
  it('every @block/@expr/frame JSON example validates against its schema', () => {
    const report = validateMarkdownFile(skillFile);
    expect(formatSnippetIssues([report])).toBe('');
    expect(report.checked).toBeGreaterThan(0);
  });
});

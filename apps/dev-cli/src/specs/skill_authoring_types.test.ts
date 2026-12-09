import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  createBlockRegistry,
  INTERNAL_BLOCK_TYPES,
} from '@noemata/frames/shared/blocks/registry/create_block_registry.ts';
import { createExpressionRegistry } from '@noemata/frames/shared/blocks/registry/create_expression_registry.ts';
import { stripFrontmatter } from '@noemata/frames/shared/blocks/nodes/blocks/md/frontmatter.ts';
import {
  collectAuthoringTypes,
  renderAuthoringTypes,
  TYPES_BEGIN_MARKER,
  TYPES_END_MARKER,
} from './skill_authoring_types.ts';
import { SKILL_DOCS_FILE, SKILL_FILE } from './skill_files.ts';

/** The text between a marker pair, exclusive of the markers themselves. */
function regionBetween(content: string, begin: string, end: string): string {
  const start = content.indexOf(begin);
  const stop = content.indexOf(end);
  return content.slice(start + begin.length, stop);
}

/**
 * The `@block/*` / `@expr/*` type keys in a Markdown fragment. Strips Markdown
 * escape backslashes first — Prettier renders a leading-underscore name as
 * `@expr/\_fn` to avoid emphasis — so the parse matches the registry's `@expr/_fn`.
 */
function parseTypes(markdown: string): string[] {
  return (markdown.replace(/\\/g, '').match(/@(?:block|expr)(?:\/[a-z0-9_]+)+/g) ?? []).sort();
}

describe('collectAuthoringTypes', () => {
  it('enumerates the registered block and expression vocabulary, sorted', () => {
    const { blockTypes, exprTypes } = collectAuthoringTypes();

    // Internal blocks are registered and left out of the vocabulary.
    expect(blockTypes).toEqual(
      createBlockRegistry()
        .types()
        .filter((type) => !INTERNAL_BLOCK_TYPES.has(type))
        .sort(),
    );
    expect(exprTypes).toEqual(createExpressionRegistry().types().sort());

    // Well-formed, non-empty, and each prefixed by its kind.
    expect(blockTypes.length).toBeGreaterThan(0);
    expect(exprTypes.length).toBeGreaterThan(0);
    expect(blockTypes.every((type) => type.startsWith('@block/'))).toBe(true);
    expect(exprTypes.every((type) => type.startsWith('@expr/'))).toBe(true);

    // A registry can only hold real types, so hallucinated ones are absent.
    expect(blockTypes).toContain('@block/stat');
    expect(exprTypes).toContain('@expr/query');
    expect(blockTypes).not.toContain('@block/markdown');
    expect(exprTypes).not.toContain('@expr/if');
  });
});

describe('renderAuthoringTypes', () => {
  it('renders both kinds with counts, round-tripping to the input vocabulary', () => {
    const types = collectAuthoringTypes();
    const rendered = renderAuthoringTypes(types);

    expect(rendered).toContain(`**Blocks** (${types.blockTypes.length})`);
    expect(rendered).toContain(`**Expressions** (${types.exprTypes.length})`);
    expect(rendered).toContain('@block/stat');
    expect(parseTypes(rendered)).toEqual([...types.blockTypes, ...types.exprTypes].sort());
  });
});

describe('committed noemata-overview skill', () => {
  it('carries exactly the registry vocabulary — a new type auto-appears, a hardcoded one fails', async () => {
    const { blockTypes, exprTypes } = collectAuthoringTypes();
    const expected = [...blockTypes, ...exprTypes].sort();

    // Every skill copy is regenerated from one source, so all must agree with
    // the registry; drift or a hand-added fake type here fails the assertion
    // (and, in CI, `gen:skill-docs --check`).
    const skills = await Promise.all(
      [SKILL_FILE, SKILL_DOCS_FILE].map((file) => readFile(file, 'utf8')),
    );
    for (const skill of skills) {
      const region = regionBetween(skill, TYPES_BEGIN_MARKER, TYPES_END_MARKER);
      expect(parseTypes(region)).toEqual(expected);
    }
  });

  it('appends the gotchas and the type list to the agent system prompt', async () => {
    // The app driver appends `stripFrontmatter(...).trim()` of the docs copy to
    // the system prompt, so assert the orientation an agent actually receives
    // contains the pitfall guidance and the vocabulary.
    const appended = stripFrontmatter(await readFile(SKILL_DOCS_FILE, 'utf8')).trim();

    expect(appended).toContain('## The rules that keep a frame rendering');
    expect(appended).toContain('Use only registered block and expression types');
    expect(appended).toContain('RegistryTypeNotRegisteredError');
    expect(appended).toContain('@block/stat');
    expect(appended).toContain('@expr/query');
  });

  it('keeps the injected orientation lean (token budget)', async () => {
    const canonical = await readFile(SKILL_FILE, 'utf8');
    const heading = '## The rules that keep a frame rendering';
    const start = canonical.indexOf(heading);
    expect(start).toBeGreaterThanOrEqual(0);
    const after = canonical.slice(start + heading.length);
    const next = after.search(/\n## /);
    const section =
      next === -1 ? canonical.slice(start) : canonical.slice(start, start + heading.length + next);

    // Roughly 4 chars per token; the winning eval variant was ~1k tokens. Keep
    // the whole gotchas + vocabulary section under this ceiling so it stays the
    // lean pitfall list, not a docs dump. The ceiling carries headroom over the
    // prose because the section embeds the generated block/expression
    // enumerations, which grow ~3 tokens per newly registered type.
    //
    // Raised from 1600 to fit the table-kind rule (`table` vs `timeseries`): a
    // frame does not validate without it, so it belongs in the list rather than
    // only in the schema reference. Trim a rule before raising this again.
    expect(section.length / 4).toBeLessThan(1700);
  });
});

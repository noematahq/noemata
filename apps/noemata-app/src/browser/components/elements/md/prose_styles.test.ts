import { describe, expect, it } from 'vitest';
import { PROSE_ISLAND_ATTR, PROSE_STYLES } from './prose_styles.ts';

const ISLAND_ROOT = `& [${PROSE_ISLAND_ATTR}]`;

/**
 * Returns prose descendant rules, excluding edge resets and island-root styles.
 * Edge resets are child selectors from the prose root and cannot reach into an
 * island.
 */
function descendantRules(): string[] {
  return Object.entries(PROSE_STYLES).flatMap(([size, styles]) =>
    Object.keys(styles)
      .filter((key) => key.startsWith('&'))
      .filter((key) => !key.includes(':first-child') && !key.includes(':last-child'))
      .filter((key) => key !== ISLAND_ROOT)
      .map((key) => `${size}: ${key}`),
  );
}

describe('PROSE_STYLES', () => {
  it('stops every element rule at a prose island', () => {
    const rules = descendantRules();
    // Guard against a vacuous pass: the descendant rules are actually in there.
    expect(rules.length).toBeGreaterThan(20);

    expect(rules.filter((key) => !key.includes(`:not([${PROSE_ISLAND_ATTR}] *)`))).toEqual([]);
  });

  it('sets prose in the prose font and returns islands to the UI font', () => {
    expect({ prose: PROSE_STYLES.md.fontFamily, island: PROSE_STYLES.md[ISLAND_ROOT] }).toEqual({
      prose: 'prose',
      island: { fontFamily: 'body' },
    });
  });

  it('draws the external-link icon after links to external URLs only', () => {
    const selectors = Object.keys(PROSE_STYLES.md).filter((key) => key.includes('::after'));
    expect(selectors.flatMap((key) => key.split(', '))).toEqual([
      '& a[href^="http:"]:not([data-prose-island] *)::after',
      '& a[href^="https:"]:not([data-prose-island] *)::after',
      '& a[href^="mailto:"]:not([data-prose-island] *)::after',
      '& a[href^="//"]:not([data-prose-island] *)::after',
    ]);
  });
});

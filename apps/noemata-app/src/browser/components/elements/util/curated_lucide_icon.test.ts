import { describe, expect, it } from 'vitest';
import * as lucide from 'lucide-react';
import DynamicCuratedLucideIcon from './dynamic_curated_lucide_icon.tsx';
import { CURATED_LUCIDE_ICON_NAMES } from './curated_lucide_icon_names.ts';

describe('curated Lucide icons', () => {
  it('resolves every curated name to a glyph', () => {
    const unresolved = CURATED_LUCIDE_ICON_NAMES.filter(
      (name) => DynamicCuratedLucideIcon({ name }) === null,
    );
    expect(unresolved).toEqual([]);
  });

  it('contains only names exported by Lucide', () => {
    const registry = lucide as Record<string, unknown>;
    const toLucideName = (name: string) =>
      name
        .split('-')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join('');
    expect(CURATED_LUCIDE_ICON_NAMES.filter((name) => !registry[toLucideName(name)])).toEqual([]);
  });
});

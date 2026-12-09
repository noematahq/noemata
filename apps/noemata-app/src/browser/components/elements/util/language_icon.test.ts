import { describe, expect, it } from 'vitest';
import * as lucide from 'lucide-react';
import DynamicLanguageIcon from './dynamic_language_icon.tsx';
import { LANGUAGE_ICON_NAMES, isLanguageIconName } from './language_icon_names.ts';

/** kebab-case (`chevron-right`) → Lucide export name (`ChevronRight`). */
function toLucideName(name: string): string {
  return name
    .split('-')
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

describe('language icons', () => {
  // The declared names and the glyph registry live in separate modules — the
  // names must stay off the first-paint path, the glyphs behind a lazy chunk —
  // so nothing but this test stops a declared name losing its glyph and
  // silently rendering nothing. The reverse (a glyph absent from the list) is
  // caught too: an unlisted name never dispatches to the language set.
  it('resolves a glyph for every declared name', () => {
    const unresolved = LANGUAGE_ICON_NAMES.filter((name) => DynamicLanguageIcon({ name }) === null);
    expect(unresolved).toEqual([]);
  });

  it('renders nothing for an unknown language', () => {
    expect(DynamicLanguageIcon({ name: 'cobol' })).toBeNull();
  });

  it('recognises language names', () => {
    expect(LANGUAGE_ICON_NAMES.every(isLanguageIconName)).toBe(true);
    expect(isLanguageIconName('chevron-right')).toBe(false);
  });

  // These names are bare `telemetry.sdk.language` values, so they share a
  // namespace with Lucide's. Language marks resolve first, so a Lucide icon
  // that ever takes one of these names would be silently unreachable — fail
  // here instead, and namespace the clashing name.
  it('does not shadow a Lucide icon', () => {
    const registry = lucide as Record<string, unknown>;
    const shadowed = LANGUAGE_ICON_NAMES.filter((name) => registry[toLucideName(name)]);
    expect(shadowed).toEqual([]);
  });
});

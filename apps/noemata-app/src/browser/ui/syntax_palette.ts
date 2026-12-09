/**
 * Syntax highlighting hues, sourced from the GitHub light/dark themes. Exact
 * syntax colors aren't expressible by the design-system token scale, so this one
 * literal palette is the intended exception — and sharing it keeps a code block
 * identically colored across every surface that highlights code (the
 * `CodeRenderer` used by `@element/code` / `@element/md`, and the Monaco editor
 * behind notebook blocks).
 *
 * Surrounding chrome — the surface, default text, punctuation — is *not* here;
 * each surface draws that from Chakra tokens (`bg`, `fg`, `fg.muted`) so it
 * tracks the design system and color mode.
 */
export interface SyntaxHue {
  light: string;
  dark: string;
}

export const SYNTAX_HUES = {
  /** Keywords, types, language constants. */
  keyword: { light: '#d73a49', dark: '#ff7b72' },
  /** Titles — class and function names. */
  title: { light: '#6f42c1', dark: '#d2a8ff' },
  /** Attributes / object keys, numbers, literals. */
  attr: { light: '#005cc5', dark: '#79c0ff' },
  /** String and regexp values. */
  string: { light: '#032f62', dark: '#a5d6ff' },
  /** Built-ins and symbols. */
  builtin: { light: '#e36209', dark: '#ffa657' },
  /** Comments. */
  comment: { light: '#6a737d', dark: '#8b949e' },
  /** Tag and selector names, quotes. */
  name: { light: '#22863a', dark: '#7ee787' },
  /** Markup headings / sections. */
  section: { light: '#005cc5', dark: '#1f6feb' },
  /** List bullets. */
  bullet: { light: '#735c0f', dark: '#f2cc60' },
} as const satisfies Record<string, SyntaxHue>;

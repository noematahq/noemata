import type { NoemataEditorTheme } from './editor.tsx';

/** Returns the same foreground color for each Monaco bracket highlight level. */
export function bracketHighlight(color: string): Record<string, string> {
  return Object.fromEntries(
    [1, 2, 3, 4, 5, 6].map((level) => [`editorBracketHighlight.foreground${level}`, color]),
  );
}

const TRANSPARENT = '#00000000';

/** Returns low-opacity editor highlight colors derived from the theme overlay color. */
export function editorChromeColors(overlay: '#000000' | '#ffffff'): Record<string, string> {
  return {
    'editor.lineHighlightBackground': `${overlay}07`,
    'editor.lineHighlightBorder': TRANSPARENT,
    'editorIndentGuide.background': `${overlay}0a`,
    'editorIndentGuide.background1': `${overlay}0a`,
    'editorIndentGuide.activeBackground': `${overlay}1c`,
    'editorIndentGuide.activeBackground1': `${overlay}1c`,
    'editorBracketPairGuide.background1': `${overlay}0a`,
    'editorBracketPairGuide.activeBackground1': `${overlay}1c`,
    'editorBracketMatch.background': `${overlay}0c`,
    'editorBracketMatch.border': TRANSPARENT,
    'editor.wordHighlightBackground': `${overlay}08`,
    'editor.wordHighlightStrongBackground': `${overlay}12`,
    'editor.selectionHighlightBackground': `${overlay}08`,
    'scrollbarSlider.background': `${overlay}26`,
    'scrollbarSlider.hoverBackground': `${overlay}40`,
    'scrollbarSlider.activeBackground': `${overlay}59`,
  };
}

export const editorLightTheme: NoemataEditorTheme = {
  base: 'vs',
  colors: {
    'editorError.foreground': '#c62828',
    'editorError.background': TRANSPARENT,
    'editorGutter.errorBackground': '#c62828',
    ...editorChromeColors('#000000'),
    ...bracketHighlight('#9a9aa0'),
  },
};

export const editorDarkTheme: NoemataEditorTheme = {
  base: 'vs-dark',
  colors: {
    'editorError.foreground': '#ef5350',
    'editorError.background': TRANSPARENT,
    'editorGutter.errorBackground': '#ef5350',
    ...editorChromeColors('#ffffff'),
    ...bracketHighlight('#6e6e78'),
  },
};

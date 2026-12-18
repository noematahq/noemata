/**
 * Single dark TextMate theme for Expressive Code across both `/blog` and `/docs`,
 * matching the home page's `.showcase-code` palette (`brand.css`).
 */
export const noemataDarkTheme = {
  name: 'noemata-dark',
  type: 'dark' as const,
  colors: {
    'editor.background': '#011313',
    'editor.foreground': '#e5e5e5',
    'editor.selectionBackground': '#1f3a37',
    focusBorder: '#ff45a3',
    'tab.activeBackground': '#011313',
    'tab.activeForeground': '#ffffff',
    'tab.inactiveBackground': '#091f1f',
    'tab.inactiveForeground': '#a8a8a8',
    'editorGroupHeader.tabsBackground': '#091f1f',
    'panel.border': '#1b3232',
    'terminal.background': '#011313',
    'terminal.foreground': '#e5e5e5',
  },
  tokenColors: [
    {
      scope: ['comment', 'punctuation.definition.comment'],
      settings: { foreground: '#a8a8a8' },
    },
    {
      scope: ['keyword', 'storage', 'storage.type', 'storage.modifier'],
      settings: { foreground: '#ff45a3' },
    },
    {
      scope: ['keyword.operator', 'constant', 'constant.numeric', 'constant.language'],
      settings: { foreground: '#22d3ee' },
    },
    {
      scope: [
        'string',
        'punctuation.definition.string',
        'meta.embedded.expression',
        'constant.other.placeholder',
      ],
      settings: { foreground: '#ffd60a' },
    },
    {
      scope: ['support.type.property-name', 'meta.object-literal.key'],
      settings: { foreground: '#22d3ee' },
    },
    {
      scope: [
        'entity.name.function',
        'support.function',
        'entity.name.type',
        'entity.name.tag',
        'entity.other.attribute-name',
        'variable.other.object',
        'variable.other.property',
      ],
      settings: { foreground: '#ffffff' },
    },
    {
      scope: ['variable', 'variable.parameter', 'source.sql'],
      settings: { foreground: '#e5e5e5' },
    },
    {
      scope: ['punctuation', 'meta.brace', 'punctuation.separator', 'punctuation.terminator'],
      settings: { foreground: '#a8a8a8' },
    },
    {
      scope: ['markup.heading', 'entity.name.section'],
      settings: { foreground: '#ffffff' },
    },
    {
      scope: ['markup.inline.raw', 'markup.fenced_code'],
      settings: { foreground: '#ffd60a' },
    },
    {
      scope: ['markup.underline.link'],
      settings: { foreground: '#ff45a3' },
    },
  ],
};

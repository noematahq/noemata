import { describe, expect, it } from 'vitest';
import {
  browserSplitOf,
  editorPanelLayoutOf,
  SIDE_BY_SIDE_MIN_WIDTH,
} from './editor_panel_layout.ts';

describe('editorPanelLayoutOf', () => {
  it('chooses the layout from the open file, the browser toggle, and the width', () => {
    const narrow = SIDE_BY_SIDE_MIN_WIDTH - 1;
    const wide = SIDE_BY_SIDE_MIN_WIDTH;
    const cases = [
      { width: narrow, fileOpen: false, browserOpen: false },
      { width: wide, fileOpen: false, browserOpen: true },
      { width: narrow, fileOpen: true, browserOpen: false },
      { width: wide, fileOpen: true, browserOpen: false },
      { width: narrow, fileOpen: true, browserOpen: true },
      { width: wide, fileOpen: true, browserOpen: true },
    ];
    expect(
      cases.map((input) => `${JSON.stringify(input)} → ${editorPanelLayoutOf(input)}`),
    ).toEqual([
      '{"width":719,"fileOpen":false,"browserOpen":false} → browser',
      '{"width":720,"fileOpen":false,"browserOpen":true} → browser',
      '{"width":719,"fileOpen":true,"browserOpen":false} → editor',
      '{"width":720,"fileOpen":true,"browserOpen":false} → editor',
      '{"width":719,"fileOpen":true,"browserOpen":true} → browser',
      '{"width":720,"fileOpen":true,"browserOpen":true} → browser-and-editor',
    ]);
  });
});

describe('browserSplitOf', () => {
  it('fills the panel with the shown side, and keeps a side-by-side split within the minimum widths', () => {
    const split = (layout: 'browser' | 'editor' | 'browser-and-editor', browserShare: number) =>
      browserSplitOf({ layout, width: 800, browserShare });
    expect({
      browser: split('browser', 0.3),
      editor: split('editor', 0.3),
      sideBySide: split('browser-and-editor', 0.3),
      tooNarrow: split('browser-and-editor', 0.05),
      tooWide: split('browser-and-editor', 0.9),
    }).toEqual({
      browser: { size: [100, 0], minSize: [0, 0] },
      editor: { size: [0, 100], minSize: [0, 0] },
      sideBySide: { size: [30, 70], minSize: [20, 50] },
      tooNarrow: { size: [20, 80], minSize: [20, 50] },
      tooWide: { size: [50, 50], minSize: [20, 50] },
    });
  });
});

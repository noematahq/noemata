/**
 * The narrowest editor panel, in pixels, that shows the file browser beside
 * the editor: a 240px browser column next to a 480px editor, which fits about
 * 60 characters of code. A narrower panel shows one of the two.
 */
export const SIDE_BY_SIDE_MIN_WIDTH = 720;

/** What the editor panel body shows below the tabs. */
export type EditorPanelLayout = 'browser' | 'editor' | 'browser-and-editor';

/**
 * The editor panel layout for a panel `width` pixels wide. The browser fills
 * the panel when no file is open. With a file open, the browser shows only
 * when `browserOpen` is set: beside the editor when the panel is at least
 * {@link SIDE_BY_SIDE_MIN_WIDTH} wide, and in place of the editor otherwise.
 */
export function editorPanelLayoutOf({
  width,
  fileOpen,
  browserOpen,
}: {
  width: number;
  fileOpen: boolean;
  browserOpen: boolean;
}): EditorPanelLayout {
  if (!fileOpen) {
    return 'browser';
  }
  if (!browserOpen) {
    return 'editor';
  }
  return width >= SIDE_BY_SIDE_MIN_WIDTH ? 'browser-and-editor' : 'browser';
}

/** The browser's default share of the panel width when it shows beside the editor. */
export const DEFAULT_BROWSER_SHARE = 1 / 3;
/** The narrowest browser column, in pixels, that dragging the divider leaves. */
const BROWSER_MIN_WIDTH = 160;
/** The narrowest editor, in pixels, that dragging the divider leaves. */
const EDITOR_MIN_WIDTH = 400;

/** Splitter sizes for the browser and the editor, as percentages of the panel width. */
export interface BrowserSplit {
  size: [number, number];
  minSize: [number, number];
}

/**
 * The splitter sizes for `layout`. Beside the editor, the browser takes
 * `browserShare` of a panel `width` pixels wide, kept between the browser and
 * editor minimum widths. Otherwise the shown side fills the panel.
 */
export function browserSplitOf({
  layout,
  width,
  browserShare,
}: {
  layout: EditorPanelLayout;
  width: number;
  browserShare: number;
}): BrowserSplit {
  if (layout === 'browser') {
    return { size: [100, 0], minSize: [0, 0] };
  }
  if (layout === 'editor' || width <= 0) {
    return { size: [0, 100], minSize: [0, 0] };
  }
  const browserMin = (BROWSER_MIN_WIDTH / width) * 100;
  const editorMin = (EDITOR_MIN_WIDTH / width) * 100;
  const browser = Math.min(Math.max(browserShare * 100, browserMin), 100 - editorMin);
  return { size: [browser, 100 - browser], minSize: [browserMin, editorMin] };
}

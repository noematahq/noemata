import type * as Monaco from 'monaco-editor';
import { MONO_FONT_FAMILY } from './mono_font_family.ts';

/**
 * Monaco options shared by the editor and diff view. Each surface adds options
 * for its editing behavior or diff layout.
 */
export const EDITOR_VIEW_OPTIONS = {
  fontFamily: MONO_FONT_FAMILY,
  fontLigatures: true,
  automaticLayout: true,
  // Only band the active line while the editor has focus — at rest an
  // embedded source block reads as plain text.
  renderLineHighlightOnlyWhenFocus: true,
  guides: { indentation: true },
  glyphMargin: false,
  lineDecorationsWidth: 16,
  overviewRulerLanes: 0,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  scrollbar: {
    // Pass wheel input to the surrounding page when the editor reaches a scroll boundary.
    alwaysConsumeMouseWheel: false,
    useShadows: false,
    verticalScrollbarSize: 6,
    horizontalScrollbarSize: 6,
  },
  wordWrap: 'on',
  // Render hovers/suggestions in a fixed overlay at the body so they aren't
  // clipped by — or hidden under — a narrow embedded container (e.g. a
  // notebook block beside the agent panel).
  fixedOverflowWidgets: true,
} as const satisfies Monaco.editor.IEditorOptions;

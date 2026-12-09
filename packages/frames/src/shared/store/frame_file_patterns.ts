import { createPathMatcher } from '@noemata/cwd/file_system';
import { FILE_KIND_PATTERNS } from '@noemata/frames-store/file_kinds.ts';

/** Workspace globs whose contents define the frame tree. */
export const FRAME_FILE_PATTERNS = [
  ...FILE_KIND_PATTERNS,
  // Rendered files are route leaves too (Markdown today; see
  // `resolveRenderable`), and watching them here is what gives them HMR — an
  // edit invalidates the tree and bumps the file's revision like any frame.
  `@frames/**/*.md`,
  '!**/.shared/**',
];

/** Whether the file at `path` belongs to the frame tree ({@link FRAME_FILE_PATTERNS}). */
export const isFrameFile = createPathMatcher({ patterns: FRAME_FILE_PATTERNS });

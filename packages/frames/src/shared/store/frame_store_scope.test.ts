import { describe, expect, it } from 'vitest';
import { createPathMatcher } from '@noemata/cwd/file_system';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import { isOverlayPath } from '@noemata/frames-store/file_kinds.ts';
import { FRAME_FILE_PATTERNS } from './frame_file_patterns.ts';

const DIR = '@frames/root/';

describe('overlay lifecycle vs. routing (design §6.1 / §7)', () => {
  const matchesFrameGlob = createPathMatcher({ patterns: FRAME_FILE_PATTERNS });

  it('an `.overrides` overlay of a shared base is neither local nor a routable frame', () => {
    const path = `${DIR}index.frame.overrides.json`;
    expect(isLocalPath(path)).toBe(false);
    // Never enumerated as a standalone frame route.
    expect(matchesFrameGlob(path)).toBe(false);
  });

  it('an `.overrides` overlay in a local directory is local like its base', () => {
    expect(isLocalPath('@frames/ben.local/index.frame.overrides.json')).toBe(true);
  });

  it('a `.local` token in a file name names no overlay and no local file', () => {
    const path = `${DIR}index.frame.local.json`;
    expect({
      overlay: isOverlayPath(path),
      local: isLocalPath(path),
      frame: matchesFrameGlob(path),
    }).toEqual({ overlay: false, local: false, frame: false });
  });
});

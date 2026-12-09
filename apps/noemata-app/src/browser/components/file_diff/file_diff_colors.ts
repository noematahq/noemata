import { resolveToken } from '../../ui/editor/use_editor_theme.ts';

const TRANSPARENT = '#00000000';

/**
 * Returns Monaco colors for the diff view. Added and removed characters use
 * the design system's green and red.
 */
export function fileDiffColors(background: string | undefined): Record<string, string> {
  const added = resolveToken('green.solid', '#16a34a');
  const removed = resolveToken('red.solid', '#dc2626');
  return {
    'diffEditor.insertedLineBackground': TRANSPARENT,
    'diffEditor.insertedTextBackground': `${added}29`,
    'diffEditor.removedLineBackground': TRANSPARENT,
    'diffEditor.removedTextBackground': `${removed}29`,
    'diffEditorGutter.insertedLineBackground': TRANSPARENT,
    'diffEditorGutter.removedLineBackground': TRANSPARENT,
    'diffEditor.unchangedRegionBackground': background ?? TRANSPARENT,
    'diffEditor.unchangedRegionShadow': TRANSPARENT,
    'diffEditor.unchangedCodeBackground': TRANSPARENT,
  };
}

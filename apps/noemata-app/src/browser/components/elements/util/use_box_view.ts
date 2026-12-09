import type { ElementBoxProps } from '@noemata/frames/shared/blocks/nodes/blocks/box/box_element.ts';
import { resolveTintedSurface, surfaceStyles } from '../tinted_surface.ts';
import { dimensionStyles, maxDimensionStyles } from './dimension.ts';
import { useBoxOverflow } from './use_box_overflow.ts';

/** Keeps a box as wide as its content, and no wider than its parent, inside a stretching parent. */
const FIT_WIDTH = { width: 'fit-content', maxWidth: 'full' } as const;

/**
 * Returns the style props, CSS, host ref, and tinted content surface for a box.
 * With `fitWidth`, an `auto` or absent width sizes the host to its content.
 */
export function useBoxView(props: ElementBoxProps & { fitWidth?: boolean }) {
  const { ref, styles } = useBoxOverflow(props.overflow);
  const surface = resolveTintedSurface(props.backgroundColor);
  return {
    ref,
    surface,
    css: surfaceStyles(surface, { color: props.color, border: props.border }),
    styleProps: {
      ...(props.fitWidth === true &&
        (props.width === undefined || props.width === 'auto') &&
        FIT_WIDTH),
      ...dimensionStyles(props.width, props.height),
      ...maxDimensionStyles(props.maxWidth, props.maxHeight),
      ...(props.padding !== undefined && { padding: props.padding }),
      ...styles,
    },
  };
}

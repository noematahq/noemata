import {
  barsAxisPlacement,
  type PlotAxisScaleOptions,
  type PlotScaleFacetOptions,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';

type AxisSide = 'top' | 'bottom' | 'left' | 'right';

type AxisScale = PlotAxisScaleOptions | PlotScaleFacetOptions | undefined;

/** Returns whether the axis renders on `side`. Hidden axes and axes on bars occupy no margin. */
export function axisOccupies(scale: AxisScale, side: AxisSide, fallback: AxisSide): boolean {
  const axis = scale?.axis;
  if (scale === undefined || axis === false || barsAxisPlacement(axis) !== null) {
    return false;
  }
  if (axis === 'both') {
    return true;
  }
  return (typeof axis === 'string' ? axis : fallback) === side;
}

/** Axis placement for data axes and facet bands. */
export type AxisSides = {
  yOnLeft: boolean;
  yOnRight: boolean;
  xAtTop: boolean;
  xAtBottom: boolean;
  fxAtTop: boolean;
  fxAtBottom: boolean;
  fyOnLeft: boolean;
  fyOnRight: boolean;
};

/**
 * Returns the sides used by the plot's data axes and facet axes. A facet axis
 * appears opposite its data axis, or on the data axis's side when that axis is hidden.
 */
export function plotAxisSides(scales: Record<'x' | 'y' | 'fx' | 'fy', AxisScale>): AxisSides {
  const { x, y, fx, fy } = scales;
  const yOnLeft = axisOccupies(y, 'left', 'left');
  const xAtBottom = axisOccupies(x, 'bottom', 'bottom');
  const fxFallback = xAtBottom ? 'top' : 'bottom';
  const fyFallback = yOnLeft ? 'right' : 'left';
  return {
    yOnLeft,
    yOnRight: axisOccupies(y, 'right', 'left'),
    xAtTop: axisOccupies(x, 'top', 'bottom'),
    xAtBottom,
    fxAtTop: axisOccupies(fx, 'top', fxFallback),
    fxAtBottom: axisOccupies(fx, 'bottom', fxFallback),
    fyOnLeft: axisOccupies(fy, 'left', fyFallback),
    fyOnRight: axisOccupies(fy, 'right', fyFallback),
  };
}

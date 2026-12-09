import { memo, useMemo } from 'react';
import { BezierEdge, SmoothStepEdge, type EdgeProps } from '@xyflow/react';
import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { resolveEdgeColor } from '../util/resolve_color_token.ts';
import { DEFAULT_STROKE_WIDTH } from './graph_constants.ts';

export interface GraphEdgeData {
  color?: BackgroundColor;
  edgeType?: 'bezier' | 'smoothstep';
  /** Resolved stroke width in px (from the block's `weight` channel). */
  strokeWidth?: number;
  [key: string]: unknown;
}

export const GraphEdgeComponent = memo(function GraphEdgeComponent(props: EdgeProps) {
  const data = (props.data ?? {}) as GraphEdgeData;
  const color = resolveEdgeColor(data.color);
  const edgeType = data.edgeType ?? 'smoothstep';

  const strokeWidth = data.strokeWidth ?? DEFAULT_STROKE_WIDTH;

  const style = useMemo(
    () => ({
      stroke: color,
      strokeWidth,
    }),
    [color, strokeWidth],
  );

  const Component = edgeType === 'bezier' ? BezierEdge : SmoothStepEdge;

  return <Component {...props} style={style} />;
});

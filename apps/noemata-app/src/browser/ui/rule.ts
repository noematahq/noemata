type Edge = 'top' | 'bottom' | 'start' | 'end';

const EDGE_OFFSETS: Record<Edge, (width: number) => string> = {
  top: (width) => `0 ${width}px`,
  bottom: (width) => `0 -${width}px`,
  start: (width) => `${width}px 0`,
  end: (width) => `-${width}px 0`,
};

/** Returns inset-shadow styles for rules on the requested edges. */
export function edgeRule(
  edges: Edge | Edge[],
  color: string,
  options?: { width?: number; also?: string },
) {
  const width = options?.width ?? 1;
  const shadows = [edges]
    .flat()
    .map((edge) => `inset ${EDGE_OFFSETS[edge](width)} 0 0 {colors.${color}}`);
  return {
    boxShadow: [...shadows, ...(options?.also === undefined ? [] : [options.also])].join(', '),
  };
}

/** Returns outline styles for a rule around a box. */
export function outlineRule(
  color: string,
  options?: { width?: number; style?: 'solid' | 'dashed' },
) {
  const width = options?.width ?? 1;
  return {
    outlineWidth: `${width}px`,
    outlineStyle: options?.style ?? 'solid',
    outlineColor: color,
    outlineOffset: `-${width}px`,
  } as const;
}

/**
 * Returns styles that draw `rule` on a `::after` layer above the box's content.
 * Use it when positioned content inside the box, such as a Monaco editor,
 * covers the box's own shadows and outline.
 */
export function overlayRule(rule: ReturnType<typeof edgeRule> | ReturnType<typeof outlineRule>) {
  return {
    position: 'relative',
    _after: {
      content: '""',
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none',
      zIndex: 1,
      ...rule,
    },
  } as const;
}

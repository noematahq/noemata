import type { Format } from '@noemata/format/format.ts';
import type {
  PlotScales,
  ResolvedPlotScales,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';

type Domain = (string | number)[];

/**
 * Resolves each scale's `format`, `label`, `domain`, and `zero` expressions
 * before `lowerPlotScales` passes those values to the element.
 *
 * Every scale's fields are resolved in one batch: the hooks run unconditionally
 * and in a fixed order, so a scale appearing or disappearing between renders
 * doesn't shift the hook sequence.
 */
export function useResolvedScales(scales: PlotScales | undefined): ResolvedPlotScales | undefined {
  const [
    xFormat,
    yFormat,
    colorFormat,
    fxFormat,
    fyFormat,
    xLabel,
    yLabel,
    fxLabel,
    fyLabel,
    xDomain,
    yDomain,
    colorDomain,
    fxDomain,
    fyDomain,
    xZero,
    yZero,
  ] = useAsyncValue([
    useExpressionValue<Format>(scales?.x?.format),
    useExpressionValue<Format>(scales?.y?.format),
    useExpressionValue<Format>(scales?.color?.format),
    useExpressionValue<Format>(scales?.fx?.format),
    useExpressionValue<Format>(scales?.fy?.format),
    useExpressionValue<string>(scales?.x?.label),
    useExpressionValue<string>(scales?.y?.label),
    useExpressionValue<string>(scales?.fx?.label),
    useExpressionValue<string>(scales?.fy?.label),
    useExpressionValue<Domain>(scales?.x?.domain),
    useExpressionValue<Domain>(scales?.y?.domain),
    useExpressionValue<Domain>(scales?.color?.domain),
    useExpressionValue<Domain>(scales?.fx?.domain),
    useExpressionValue<Domain>(scales?.fy?.domain),
    useExpressionValue<boolean>(scales?.x?.zero),
    useExpressionValue<boolean>(scales?.y?.zero),
  ]);

  return useMemo(
    () =>
      scales && {
        ...(scales.x !== undefined && {
          x: { ...scales.x, format: xFormat, label: xLabel, domain: xDomain, zero: xZero },
        }),
        ...(scales.y !== undefined && {
          y: { ...scales.y, format: yFormat, label: yLabel, domain: yDomain, zero: yZero },
        }),
        ...(scales.color !== undefined && {
          color: { ...scales.color, format: colorFormat, domain: colorDomain },
        }),
        ...(scales.fx !== undefined && {
          fx: { ...scales.fx, format: fxFormat, label: fxLabel, domain: fxDomain },
        }),
        ...(scales.fy !== undefined && {
          fy: { ...scales.fy, format: fyFormat, label: fyLabel, domain: fyDomain },
        }),
      },
    [
      scales,
      xFormat,
      yFormat,
      colorFormat,
      fxFormat,
      fyFormat,
      xLabel,
      yLabel,
      fxLabel,
      fyLabel,
      xDomain,
      yDomain,
      colorDomain,
      fxDomain,
      fyDomain,
      xZero,
      yZero,
    ],
  );
}

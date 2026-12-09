import type { PlotFacetMarkOptions } from './facet_mark_options.ts';
import type { PlotMarkStyleOptions } from './mark_style_options.ts';
import type { PlotXYMarkOptions } from './xy_mark_options.ts';

interface PlotLineMarkProps extends PlotXYMarkOptions, PlotMarkStyleOptions, PlotFacetMarkOptions {
  /** The curve interpolation, e.g. 'linear'/'step'/'basis'. */
  curve?: string;
}

/** Generic line mark. */
export type PlotLineMark = {
  line: PlotLineMarkProps;
};

/** Vertical line mark — x is quantitative, y is the domain. */
export type PlotLineXMark = {
  lineX: PlotLineMarkProps;
};

/** Horizontal line mark — y is quantitative, x is the domain. */
export type PlotLineYMark = {
  lineY: PlotLineMarkProps;
};

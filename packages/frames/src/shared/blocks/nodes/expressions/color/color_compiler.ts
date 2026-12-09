import { map, type Observable } from 'rxjs';
import { q, type QueryCaseNode, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { aliasedSelectItem } from '@noemata/sql/structured_query.ts';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import type { Table } from '@noemata/table/table.ts';
import {
  normalizeColorScaleType,
  type ColorScaleBinType,
} from '@noemata/frames-schema/blocks/nodes/blocks/color_scale/color_scale_options.ts';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import {
  describePaletteAliasError,
  type ChartPaletteAliases,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/chart_palettes.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import {
  TONE_SCHEMES,
  type ExprColorInput,
  type ExprColorMapping,
  type ExprColorPalette,
  type ExprColorScale,
  type TonePaletteName,
} from '@noemata/frames-schema/blocks/nodes/expressions/color/color_schema.ts';
import { toDataTableExpression } from '../data_table/data_table_compiler.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { ExprColorPaletteError, ExprColorScaleError } from './color_errors.ts';
import { PALETTE_TONE_MAP } from './palette_tone_map.ts';

const DEFAULT_UNKNOWN: BackgroundColor = 'default';
const DEFAULT_OUTPUT_NAME = 'color';
const DEFAULT_SCHEME = 'alert';

/**
 * `@expr/color` adds a color column to the source. The `value` expression
 * selects the palette entry or scale range, `as` sets the column name
 * (default `color`), and `unknown` supplies the color for unmatched values.
 * A palette compares values for equality; a scale assigns colors by its
 * configured thresholds, quantization, or quantiles.
 */
class ColorExpression extends ExpressionInstance<ExprColorInput, Table> {
  readonly output$: Observable<Table>;
  private readonly resolve: ExpressionSlot<ExprColorMapping>;
  private readonly wrap: ExpressionSlot<Table>;
  private input: ExprColorInput | null = null;
  private color: unknown = undefined;
  private from: unknown = undefined;
  private outputName: string | null = null;
  private value: QueryValueExpressionText | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.resolve = new ExpressionSlot<ExprColorMapping>(env);
    this.wrap = new ExpressionSlot<Table>(env);
    this.output$ = this.wrap.output$;
  }

  next(input: ExprColorInput): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput(input);
    const { value, color, as } = props;
    const outputName = as ?? DEFAULT_OUTPUT_NAME;
    if (color !== this.color) {
      // A scale's `domain` may be an expression, so `@expr/resolve` resolves
      // every expression embedded in `color` and the select list follows it.
      this.resolve.set(expr('@expr/resolve', color));
    }
    if (from !== this.from || outputName !== this.outputName || value !== this.value) {
      const select$ = this.resolve.output$.pipe(
        map((mapping) => [
          '*',
          aliasedSelectItem<never, QueryExpressionNode>(
            outputName,
            buildMappingCase(mapping, value),
          ),
        ]),
        abortableShareReplay(),
      );
      this.wrap.set(
        expr('@expr/unbound_query', {
          from: toDataTableExpression(from),
          select: asExpression(select$),
        }),
      );
    }
    this.input = input;
    this.color = color;
    this.from = from;
    this.outputName = outputName;
    this.value = value;
  }

  dispose(): void {
    this.resolve.dispose();
    this.wrap.dispose();
  }
}

function buildMappingCase(
  mapping: ExprColorMapping,
  value: QueryValueExpressionText,
): QueryCaseNode {
  return 'palette' in mapping
    ? buildColorCase(normalizePalette(mapping.palette), value)
    : buildScaleCase(mapping.scale, value);
}

/** A tone palette with the long form's defaults filled in. */
interface NormalizedPalette {
  name: TonePaletteName;
  unknown: BackgroundColor;
  aliases: ChartPaletteAliases;
}

/**
 * Build the `CASE WHEN <value> = <entry> THEN <tone> … ELSE <unknown>` node
 * for a tone palette. One branch per palette entry, in the palette's
 * declaration order, followed by one branch per alias with its target's tone.
 */
export function buildColorCase(
  palette: NormalizedPalette,
  value: QueryValueExpressionText,
): QueryCaseNode {
  const aliasError = describePaletteAliasError(palette.name, palette.aliases);
  if (aliasError !== undefined) {
    throw new ExprColorPaletteError(aliasError);
  }
  const toneMap: Record<string, BackgroundColor> = PALETTE_TONE_MAP[palette.name];
  const valueNode = q.uncached.syntax.expression(value);
  const branches = [
    ...Object.entries(toneMap),
    ...Object.entries(palette.aliases).map(([alias, target]) => [alias, toneMap[target]] as const),
  ];
  return q.uncached.case({
    branches: branches.map(([match, tone]) => ({
      when: q.uncached.binary(valueNode, { equal: {} }, q.uncached.string(match)),
      then: q.uncached.string(tone),
    })),
    else: q.uncached.string(palette.unknown),
  });
}

/**
 * Build the `CASE` node for a numeric scale. A null value takes `unknown`;
 * every other branch tests which step `value` falls in:
 *
 * - `threshold`: `WHEN <value> < <boundary_i> THEN <tone_i>`, one branch per
 *   boundary, `ELSE` the last tone.
 * - `quantize`: the same comparisons at equal-width boundaries across
 *   `domain`, or across `min(<value>) OVER ()` / `max(<value>) OVER ()` when
 *   `domain` is omitted. A column whose values are all equal takes the first
 *   tone.
 * - `quantile`: `WHEN <cumulative count> * <steps> <= <total count> * (i + 1)
 *   THEN <tone_i>`, where the cumulative count is `count(<value>) OVER (ORDER
 *   BY <value>)`. Rows with equal values share a count, so they share a tone.
 */
export function buildScaleCase(
  scale: ExprColorScale,
  value: QueryValueExpressionText,
): QueryCaseNode {
  const valueNode = q.uncached.syntax.expression(value);
  const unknown = scale.unknown ?? DEFAULT_UNKNOWN;
  const below = (boundary: QueryExpressionNode) =>
    q.uncached.binary(valueNode, { less_than: {} }, boundary);
  const { type, n } = normalizeColorScaleType(scale.type);
  switch (type) {
    case 'threshold': {
      const domain = checkedDomain(scale.domain);
      const tones = stepTones(scale, type, domain.length + 1);
      return stepCase(valueNode, tones, unknown, [], (step) =>
        below(q.uncached.number(domain[step]!)),
      );
    }
    case 'quantize': {
      const tones = stepTones(scale, type, n);
      const steps = q.uncached.number(tones.length);
      // Boundary `i` is `min + (max - min) * (i + 1) / steps`.
      const boundary = (min: QueryExpressionNode, max: QueryExpressionNode, step: number) =>
        q.uncached.binary(
          min,
          { add: {} },
          q.uncached.binary(
            q.uncached.binary(
              q.uncached.binary(max, { subtract: {} }, min),
              { multiply: {} },
              q.uncached.number(step + 1),
            ),
            { divide: {} },
            steps,
          ),
        );
      if (scale.domain !== undefined) {
        const domain = checkedDomain(scale.domain);
        if (domain.length !== 2) {
          throw new ExprColorScaleError(
            `a quantize scale \`domain\` must resolve to [min, max], got ${describeDomain(domain)}.`,
          );
        }
        const [min, max] = domain as [number, number];
        return stepCase(valueNode, tones, unknown, [], (step) =>
          below(q.uncached.number(min + ((max - min) * (step + 1)) / tones.length)),
        );
      }
      // TODO: the in-memory planner (`plan_window.ts`) plans only `row_number`,
      // `count` and `sum` windows, so a quantize scale without a `domain` always
      // runs on the database; plan `min` / `max` windows to run it in memory.
      const min = q.uncached.over(
        q.uncached.aggregate('min', { expressions: [valueNode] }),
        q.uncached.windowSpecification({}),
      );
      const max = q.uncached.over(
        q.uncached.aggregate('max', { expressions: [valueNode] }),
        q.uncached.windowSpecification({}),
      );
      return stepCase(
        valueNode,
        tones,
        unknown,
        [{ when: q.uncached.binary(min, { equal: {} }, max), then: q.uncached.string(tones[0]!) }],
        (step) => below(boundary(min, max, step)),
      );
    }
    case 'quantile': {
      if (scale.domain !== undefined) {
        throw new ExprColorScaleError(
          'a quantile scale reads its steps from the rows and takes no `domain`.',
        );
      }
      const tones = stepTones(scale, type, n);
      const count = q.uncached.aggregate('count', { expressions: [valueNode] });
      const cumulative = q.uncached.over(
        count,
        q.uncached.windowSpecification({ order_by: [q.uncached.sort(valueNode)] }),
      );
      const total = q.uncached.over(count, q.uncached.windowSpecification({}));
      return stepCase(valueNode, tones, unknown, [], (step) =>
        q.uncached.binary(
          q.uncached.binary(cumulative, { multiply: {} }, q.uncached.number(tones.length)),
          { less_than_or_equal: {} },
          q.uncached.binary(total, { multiply: {} }, q.uncached.number(step + 1)),
        ),
      );
    }
  }
  // Only a scale built from unvalidated input reaches here.
  throw new ExprColorScaleError('a scale needs a `type`.');
}

/**
 * `CASE WHEN <value> IS NULL THEN <unknown> <leading branches> WHEN <in step 0>
 * THEN <tone_0> … ELSE <last tone> END`, where `inStep(i)` is the test for step
 * `i`.
 */
function stepCase(
  valueNode: QueryExpressionNode,
  tones: readonly BackgroundColor[],
  unknown: BackgroundColor,
  leading: QueryCaseNode['body']['branches'],
  inStep: (step: number) => QueryExpressionNode,
): QueryCaseNode {
  return q.uncached.case({
    branches: [
      { when: q.uncached.isNull(valueNode), then: q.uncached.string(unknown) },
      ...leading,
      ...tones
        .slice(0, -1)
        .map((tone, step) => ({ when: inStep(step), then: q.uncached.string(tone) })),
    ],
    else: q.uncached.string(tones.at(-1)!),
  });
}

/**
 * The tone for each step, low to high. `steps` is the step count the scale
 * fixes (a threshold's boundaries plus one, or an authored bucket count); when
 * it is `undefined`, the scale takes one step per tone. A `scheme` is sampled
 * evenly to the step count; a `range` must list one tone per step.
 */
function stepTones(
  scale: ExprColorScale,
  type: ColorScaleBinType,
  steps: number | undefined,
): readonly BackgroundColor[] {
  if (steps !== undefined && (!Number.isInteger(steps) || steps < 1)) {
    throw new ExprColorScaleError(
      `a ${type} scale needs a whole number of steps of at least 1, got ${steps}.`,
    );
  }
  const ramp = scale.range ?? TONE_SCHEMES[scale.scheme ?? DEFAULT_SCHEME];
  const tones = scale.reverse ? [...ramp].reverse() : ramp;
  if (steps === undefined) {
    return tones;
  }
  if (scale.range !== undefined && scale.range.length !== steps) {
    throw new ExprColorScaleError(
      `a ${type} scale with ${steps} steps needs ${steps} tones in \`range\`, got ${scale.range.length}.`,
    );
  }
  return Array.from(
    { length: steps },
    (_, index) => tones[steps === 1 ? 0 : Math.round((index * (tones.length - 1)) / (steps - 1))]!,
  );
}

/**
 * A scale's `domain` as numbers. The schema checks a literal domain; a domain
 * expression can resolve to anything, including bigint boundaries read from an
 * integer column.
 */
function checkedDomain(domain: unknown): readonly number[] {
  const boundaries = Array.isArray(domain)
    ? domain.map((boundary: unknown) =>
        typeof boundary === 'bigint' ? Number(boundary) : boundary,
      )
    : [];
  if (
    boundaries.length === 0 ||
    !boundaries.every(
      (boundary: unknown): boundary is number =>
        typeof boundary === 'number' && Number.isFinite(boundary),
    )
  ) {
    throw new ExprColorScaleError(
      `scale \`domain\` must resolve to a non-empty list of numbers, got ${describeDomain(domain)}.`,
    );
  }
  for (let index = 1; index < boundaries.length; index++) {
    if (boundaries[index]! <= boundaries[index - 1]!) {
      throw new ExprColorScaleError(
        `scale \`domain\` must be strictly ascending, got ${describeDomain(boundaries)}.`,
      );
    }
  }
  return boundaries;
}

/** A resolved domain as JSON for an error message; bigints print as their digits. */
function describeDomain(domain: unknown): string {
  return JSON.stringify(domain, (_, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  );
}

function normalizePalette(palette: ExprColorPalette): NormalizedPalette {
  if (typeof palette === 'string') {
    return { name: palette, unknown: DEFAULT_UNKNOWN, aliases: {} };
  }
  return {
    name: palette.name,
    unknown: palette.unknown ?? DEFAULT_UNKNOWN,
    aliases: palette.aliases ?? {},
  };
}

export default ColorExpression;

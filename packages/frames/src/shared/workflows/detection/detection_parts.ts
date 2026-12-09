import type { InternedMark, MarkedFields, MarkedVariants } from '@noemata/sql/interned_mark.ts';
import type { QueryBuilder } from '@noemata/sql/query_node.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import {
  markComposedEmitProps,
  type ComposedEmitProps,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import type { AlertStateDefinition } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import type {
  ResolvedDetectionAppears,
  ResolvedDetectionBurnRate,
  ResolvedDetectionChanges,
  ResolvedDetectionDisappears,
  ResolvedDetectionExtract,
  ResolvedDetectionThreshold,
  ResolvedDetectionValueChange,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { alertLevelsNode, expectAlertLevels, type AlertLevelsNode } from './alert_levels_node.ts';
import {
  burnRateEvaluationWindows,
  burnRateLattice,
  type BurnRateLattice,
} from './burn_rate_lattice.ts';
import {
  burnRateDefinitionStatement,
  markBurnRateStatementArguments,
  type BurnRateStatementArguments,
} from './burn_rate_query.ts';
import { CHANGES_COLUMNS, changesDensify } from './changes_evaluation.ts';
import type {
  BurnRateDetectionNode,
  ChangesDetectionNode,
  ThresholdDetectionNode,
} from './detection_node.ts';
import type { QueryNumberLiteralNode } from './detection_query.ts';
import { extractLimit } from './extract_evaluation.ts';
import { alertUpGate, seenHorizon } from './identity_evaluation.ts';
import {
  defaultDetectionEmit,
  markResolvedDetectionEmits,
  resolveDetectionEmits,
  type ResolvedDetectionEmits,
} from './resolve_alert_emit.ts';
import {
  markSeenAdvance,
  seenAdvanceTemplate,
  seenGateThreshold,
  type SeenAdvance,
  type SeenAdvanceConfig,
  type SeenGateThresholds,
} from './seen_query.ts';
import { thresholdLevels, thresholdLimit, type ThresholdLevels } from './threshold_evaluation.ts';

/**
 * The parts of a threshold detection that its document and resolved
 * settings fix. The definition node builds them when the settings resolve
 * at document parse, and every instance reads them.
 */
export interface ThresholdParts {
  /** The level flags of the alert, or `null` without an alert. */
  readonly levels: ThresholdLevels | null;
  readonly emits: ResolvedDetectionEmits;
  /** The resolved `limit`, or `null` without one. */
  readonly limit: QueryNumberLiteralNode | null;
}

/** Passes the levels, the emits and the limit of `parts` to `mark`. */
export function markThresholdParts(
  {
    levels,
    emits,
    limit,
  }: MarkedFields<ThresholdParts, { levels: 'mark'; emits: 'mark'; limit: 'mark' }>,
  mark: InternedMark,
): void {
  if (levels !== null && 'selected' in levels) {
    mark.node(levels.selected);
  }
  markResolvedDetectionEmits(emits, mark);
  if (limit !== null) {
    mark.node(limit);
  }
}

/** The {@link ThresholdParts} of `detection` over its definition node `node`. */
export function thresholdParts(
  build: QueryBuilder,
  detection: ResolvedDetectionThreshold,
  node: ThresholdDetectionNode,
): ThresholdParts {
  const definition = detection.alert;
  return {
    levels: definition === undefined ? null : thresholdLevels(build, definition, node),
    emits: resolveDetectionEmits(build, {
      kind: 'threshold',
      alert: definition,
      detectionEmit: detection.emit,
    }),
    limit: thresholdLimit(build, detection),
  };
}

/** The parts of an extract detection that its document and resolved settings fix. */
export interface ExtractParts {
  /** The emit of the selected rows, or `null` for a detection that emits none. */
  readonly emit: ComposedEmitProps | null;
  /** The resolved `limit`, or `null` without one. */
  readonly limit: QueryNumberLiteralNode | null;
}

/** Passes the emit and the limit of `parts` to `mark`. */
export function markExtractParts(
  { emit, limit }: MarkedFields<ExtractParts, { emit: 'mark'; limit: 'mark' }>,
  mark: InternedMark,
): void {
  if (emit !== null) {
    markComposedEmitProps(emit, mark);
  }
  if (limit !== null) {
    mark.node(limit);
  }
}

export function extractParts(
  build: QueryBuilder,
  detection: ResolvedDetectionExtract,
): ExtractParts {
  return {
    emit:
      detection.emit === false
        ? null
        : detection.emit === undefined || detection.emit === true
          ? defaultDetectionEmit(build, { kind: 'extract' }, false)
          : detection.emit,
    limit: extractLimit(build, detection),
  };
}

/** The alert of a changes detection: its definition with the one-shot lifecycle, and its level flags. */
export interface ChangesAlertParts {
  readonly definition: AlertStateDefinition<string>;
  readonly levels: AlertLevelsNode;
}

/** Passes the levels of `alert` to `mark`. The definition is authored data. */
function markChangesAlertParts(
  { levels }: MarkedFields<ChangesAlertParts, { definition: 'skip'; levels: 'mark' }>,
  mark: InternedMark,
): void {
  mark.node(levels);
}

/** The parts of a changes detection that its document and resolved settings fix. */
export interface ChangesParts {
  readonly emits: ResolvedDetectionEmits;
  /** The columns of the findings: the group dimensions and the finding columns. */
  readonly flagged: readonly string[];
  /** The alert, or `null` for a detection without one. */
  readonly alert: ChangesAlertParts | null;
  /** The densify after the bucket series. */
  readonly densify: Expression;
}

/**
 * Passes the emits, the alert and the densify of `parts` to `mark`. The
 * densify is an expression, which the mark walks. The flagged columns are
 * names.
 */
export function markChangesParts(
  {
    emits,
    alert,
    densify,
  }: MarkedFields<ChangesParts, { emits: 'mark'; flagged: 'skip'; alert: 'mark'; densify: 'mark' }>,
  mark: InternedMark,
): void {
  markResolvedDetectionEmits(emits, mark);
  if (alert !== null) {
    markChangesAlertParts(alert, mark);
  }
  mark.value(densify);
}

export function changesParts(
  build: QueryBuilder,
  detection: ResolvedDetectionChanges,
  node: ChangesDetectionNode,
): ChangesParts {
  const authored = detection.alert;
  return {
    emits: resolveDetectionEmits(build, {
      kind: 'changes',
      alert: authored,
      detectionEmit: detection.emit,
    }),
    flagged: [...node.groupBy.names, ...Object.values(CHANGES_COLUMNS)],
    alert:
      authored === undefined
        ? null
        : {
            definition: {
              levels: authored.levels,
              for: 1,
              no_data: 'resolve',
              ...(authored.limit !== undefined && { limit: authored.limit }),
              ...(authored.order_by !== undefined && { order_by: authored.order_by }),
              ...(authored.body !== undefined && { body: authored.body }),
            },
            levels: expectAlertLevels(node.alert),
          },
    densify: changesDensify(detection, node.groupBy.names),
  };
}

/** The parts of an identity detection that its document and resolved settings fix. */
export interface IdentityParts {
  readonly emits: ResolvedDetectionEmits;
}

/** Passes the emits of `parts` to `mark`. */
export function markIdentityParts(
  { emits }: MarkedFields<IdentityParts, { emits: 'mark' }>,
  mark: InternedMark,
): void {
  markResolvedDetectionEmits(emits, mark);
}

/**
 * The seen set's advance of an appears or disappears detection, and the
 * thresholds of its gates, which every advance run passes as parameters.
 */
export interface SeenParts extends IdentityParts {
  readonly advance: SeenAdvance;
  readonly thresholds: SeenGateThresholds;
}

/** Passes the advance statement that `parts` adds to the identity parts to `mark`. The thresholds are numbers. */
function markSeenGates(
  {
    advance,
  }: MarkedFields<Omit<SeenParts, keyof IdentityParts>, { advance: 'mark'; thresholds: 'skip' }>,
  mark: InternedMark,
): void {
  markSeenAdvance(advance, mark);
}

/** Passes the emits, the advance statement and the gates of `parts` to `mark`. */
export function markSeenParts(parts: SeenParts, mark: InternedMark): void {
  markIdentityParts(parts, mark);
  markSeenGates(parts, mark);
}

/** The {@link SeenParts} of an appears or disappears detection. */
export function seenParts(
  build: QueryBuilder,
  input: { appears: ResolvedDetectionAppears } | { disappears: ResolvedDetectionDisappears },
): SeenParts {
  const [variant, detection] =
    'appears' in input
      ? (['appears', input.appears] as const)
      : (['disappears', input.disappears] as const);
  const config: SeenAdvanceConfig = {
    horizon: seenHorizon('appears' in input ? input.appears.remember : input.disappears.forget),
    debounce: 'appears' in input ? alertUpGate(input.appears.alert) : { occurrences: 1 },
    noData: detection.alert?.no_data ?? 'resolve',
  };
  return {
    emits: resolveDetectionEmits(build, {
      kind: variant,
      alert: detection.alert,
      detectionEmit: detection.emit,
    }),
    advance: seenAdvanceTemplate(variant, config),
    thresholds: {
      debounce: seenGateThreshold(config.debounce),
      horizon: seenGateThreshold(config.horizon),
    },
  };
}

export function valueChangeParts(
  build: QueryBuilder,
  detection: ResolvedDetectionValueChange,
): IdentityParts {
  return {
    emits: resolveDetectionEmits(build, {
      kind: 'value_change',
      alert: detection.alert,
      detectionEmit: detection.emit,
    }),
  };
}

/** The parts of a burn-rate detection that its document and resolved settings fix. */
export interface BurnRateParts {
  /** The distinct reading windows of the lattice in milliseconds, ascending. */
  readonly windows: readonly number[];
  /** The flag items of the alert's levels, or `null` without an alert. */
  readonly levels: AlertLevelsNode | null;
  readonly emits: ResolvedDetectionEmits;
  /** The evaluation statement without the SLI's count columns, which the host view resolves. */
  readonly statement: BurnRateStatementArguments;
}

/** Passes the levels, the emits and the statement of `parts` to `mark`. The windows are numbers. */
export function markBurnRateParts(
  {
    levels,
    emits,
    statement,
  }: MarkedFields<
    BurnRateParts,
    { windows: 'skip'; levels: 'mark'; emits: 'mark'; statement: 'mark' }
  >,
  mark: InternedMark,
): void {
  if (levels !== null) {
    mark.node(levels);
  }
  markResolvedDetectionEmits(emits, mark);
  markBurnRateStatementArguments(statement, mark);
}

/** The {@link BurnRateParts} of `detection` over its definition node `node`. */
export function burnRateParts(
  build: QueryBuilder,
  detection: ResolvedDetectionBurnRate,
  node: BurnRateDetectionNode,
): BurnRateParts {
  const lattice = burnRateLattice(detection);
  const windows = burnRateEvaluationWindows(lattice);
  const { levels, emits } = burnRateAlertParts(build, detection, lattice);
  return {
    windows,
    levels,
    emits,
    statement: burnRateDefinitionStatement(build, detection, node, lattice, windows, levels),
  };
}

/**
 * The level flags and resolved emits of `detection` over `lattice`, which a
 * retirement run reads without the evaluation.
 */
export function burnRateAlertParts(
  build: QueryBuilder,
  detection: ResolvedDetectionBurnRate,
  lattice: BurnRateLattice = burnRateLattice(detection),
): Pick<BurnRateParts, 'levels' | 'emits'> {
  const definition = detection.alert;
  return {
    levels: definition === undefined ? null : alertLevelsNode(build, definition),
    emits: resolveDetectionEmits(build, {
      kind: 'burn_rate',
      lattice,
      alert: definition,
      detectionEmit: detection.emit,
    }),
  };
}

/** The parts of a detection of each kind, by the kind's key in the resolved detection. */
export type DetectionParts =
  | { readonly threshold: ThresholdParts }
  | { readonly extract: ExtractParts }
  | { readonly changes: ChangesParts }
  | { readonly seen: SeenParts }
  | { readonly value_change: IdentityParts }
  | { readonly burn_rate: BurnRateParts };

/** Passes the parts of the kind of `parts` to `mark`. */
export function markDetectionParts(
  parts: MarkedVariants<
    DetectionParts,
    {
      threshold: 'mark';
      extract: 'mark';
      changes: 'mark';
      seen: 'mark';
      value_change: 'mark';
      burn_rate: 'mark';
    }
  >,
  mark: InternedMark,
): void {
  if ('threshold' in parts) {
    markThresholdParts(parts.threshold, mark);
  } else if ('extract' in parts) {
    markExtractParts(parts.extract, mark);
  } else if ('changes' in parts) {
    markChangesParts(parts.changes, mark);
  } else if ('seen' in parts) {
    markSeenParts(parts.seen, mark);
  } else if ('value_change' in parts) {
    markIdentityParts(parts.value_change, mark);
  } else {
    markBurnRateParts(parts.burn_rate, mark);
  }
}

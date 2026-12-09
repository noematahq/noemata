import type { AuthoredAlertStateDefinition } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import type {
  DetectionAppears,
  DetectionBurnRate,
  DetectionChanges,
  DetectionThreshold,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type {
  AuthoredWorkflowDefinition,
  WorkflowExecute,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import type { ExprEmitProps, EmitValue } from '@noemata/frames-schema/effects/emit_schema.ts';
import { FLEET_KINDS, type FleetConfig, type FleetKind } from './config.ts';

/** The root frame each fleet frame copies, so every frame reads the shipped OpenTelemetry view. */
export const HOST_FRAME = '@frames/@opentelemetry/index.frame.json';

/** One generated workflow and the file that holds it. */
export interface FleetWorkflow {
  index: number;
  name: string;
  kind: FleetKind;
  /** The workflows file, `@frames/@fleet/frame-<f>/rules-<j>.workflows.json`. */
  path: string;
  definition: AuthoredWorkflowDefinition;
}

/** A deterministic pseudo-random source; workflow `index` draws the same values for every count. */
class Draw {
  #state: number;

  constructor(seed: number, index: number) {
    this.#state =
      (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(index + 1, 0xc2b2ae35)) >>> 0;
  }

  /** A float in [0, 1) (mulberry32). */
  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Whether an event of probability `p` happens. */
  chance(p: number): boolean {
    return this.next() < p;
  }

  /** An integer in [min, max]. */
  integer(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** A value in [min, max) rounded to three significant digits. */
  number(min: number, max: number): number {
    return Number((min + this.next() * (max - min)).toPrecision(3));
  }

  pick<T>(values: readonly T[]): T {
    return values[Math.floor(this.next() * values.length)]!;
  }

  /** `count` distinct values of `values`, in their original order. */
  sample<T>(values: readonly T[], count: number): T[] {
    const chosen = new Set<number>();
    while (chosen.size < Math.min(count, values.length)) {
      chosen.add(Math.floor(this.next() * values.length));
    }
    return [...chosen].sort((a, b) => a - b).map((index) => values[index]!);
  }
}

/** The kind of workflow `index`, drawn by weight from the mix. */
function kindOf(draw: Draw, mix: FleetConfig['mix']): FleetKind {
  const total = FLEET_KINDS.reduce((sum, kind) => sum + mix[kind], 0);
  let point = draw.next() * total;
  for (const kind of FLEET_KINDS) {
    point -= mix[kind];
    if (point < 0 && mix[kind] > 0) {
      return kind;
    }
  }
  return FLEET_KINDS.findLast((kind) => mix[kind] > 0)!;
}

/** The generated workflows `0 … count - 1`. Workflow `i` is the same for every `count` above `i`. */
export function fleetWorkflows(config: FleetConfig, count: number): FleetWorkflow[] {
  const services = Array.from({ length: config.services }, (_, i) => `service-${i}`);
  const groupings = thresholdGroupings(config.groupings);
  return Array.from({ length: count }, (_, index) => {
    const draw = new Draw(config.seed, index);
    const kind = kindOf(draw, config.mix);
    const frame = index % config.frames;
    const file = Math.floor(index / config.frames) % config.files_per_frame;
    const name = `rule_${String(index).padStart(5, '0')}`;
    return {
      index,
      name,
      kind,
      path: `@frames/@fleet/frame-${frame}/rules-${file}.workflows.json`,
      definition: {
        title: `Rule ${index}`,
        enabled: true,
        schedule: { every: '5m' },
        execute: executeOf(kind, draw, { index, services, groupings }),
      },
    };
  });
}

/**
 * The pack files plus a host frame per fleet frame and the workflows files
 * holding the first `count` workflows.
 */
export function fleetFiles(
  packs: Record<string, string>,
  config: FleetConfig,
  count: number,
): { files: Record<string, string>; workflows: FleetWorkflow[] } {
  const workflows = fleetWorkflows(config, count);
  const files: Record<string, string> = { ...packs };
  const byPath = new Map<string, WorkflowsFileDefinition>();
  for (const workflow of workflows) {
    let file = byPath.get(workflow.path);
    if (file === undefined) {
      file = { workflows: {} };
      byPath.set(workflow.path, file);
      const directory = workflow.path.slice(0, workflow.path.lastIndexOf('/'));
      files[`${directory}/index.frame.json`] = packs[HOST_FRAME]!;
    }
    file.workflows[workflow.name] = workflow.definition;
  }
  for (const [path, file] of byPath) {
    files[path] = JSON.stringify(file);
  }
  return { files, workflows };
}

interface Context {
  index: number;
  services: readonly string[];
  /** The groupings a grouped threshold draws from, by source ({@link thresholdGroupings}). */
  groupings: Record<Reading['from'], readonly (string | string[])[]>;
}

function executeOf(kind: FleetKind, draw: Draw, context: Context): WorkflowExecute {
  switch (kind) {
    case 'threshold':
      return { threshold: threshold(draw, context, true) };
    case 'threshold_ungrouped':
      return { threshold: threshold(draw, context, false) };
    case 'changes':
      return { changes: changes(draw, context) };
    case 'appears':
      return { appears: appears(draw, context) };
    case 'burn_rate':
      return { burn_rate: burnRate(draw, context) };
  }
}

/** A reading a threshold compares, with the scale its comparator operands use. */
interface Reading {
  from: 'traces' | 'entry_requests';
  value: string;
  scale: 'ratio' | 'milliseconds' | 'count';
  /** The volume guard's count measure, for a ratio. */
  volume?: string;
  where?: string;
}

const READINGS: readonly Reading[] = [
  { from: 'traces', value: 'EntryErrorRate', scale: 'ratio', volume: 'EntryRequestCount' },
  { from: 'traces', value: 'ErrorRate', scale: 'ratio', volume: 'RequestCount' },
  { from: 'traces', value: 'DurationP95', scale: 'milliseconds' },
  { from: 'traces', value: 'DurationP99', scale: 'milliseconds' },
  { from: 'traces', value: 'quantile(0.9)(DurationMs)', scale: 'milliseconds' },
  { from: 'traces', value: 'avg(DurationMs)', scale: 'milliseconds', where: 'IsEntrySpan' },
  { from: 'traces', value: 'EntryRequestCount', scale: 'count' },
  { from: 'traces', value: "toFloat64(countIf(StatusCode = 'Error'))", scale: 'count' },
  { from: 'entry_requests', value: 'ErrorRate', scale: 'ratio', volume: 'RequestCount' },
  { from: 'entry_requests', value: 'RequestCount', scale: 'count' },
];

/** A `group_by` of a threshold over one source. */
export interface ThresholdGrouping {
  from: Reading['from'];
  group_by: string | string[];
}

/**
 * The columns a threshold groups by, for each source: table columns and
 * view scalars that the seeded spans set (`../soak/seed.ts`). `HttpMethod`
 * and `HttpRoute` are scalars of the `entry_requests` stream only.
 */
const GROUP_COLUMNS: Record<Reading['from'], readonly string[]> = {
  traces: [
    'ServiceName',
    'SpanName',
    'ServiceVersion',
    'StatusCode',
    'SpanKind',
    'DeploymentEnvironment',
    'TelemetrySdkLanguage',
  ],
  entry_requests: [
    'ServiceName',
    'Operation',
    'ServiceVersion',
    'StatusCode',
    'HttpMethod',
    'HttpRoute',
    'DeploymentEnvironment',
    'TelemetrySdkLanguage',
  ],
};

/** The groupings of the default fleet, which the catalog lists first. */
const DEFAULT_GROUPINGS: readonly ThresholdGrouping[] = [
  { from: 'traces', group_by: 'ServiceName' },
  { from: 'entry_requests', group_by: 'ServiceName' },
  { from: 'traces', group_by: ['ServiceName', 'SpanName'] },
  { from: 'entry_requests', group_by: ['ServiceName', 'Operation'] },
  { from: 'traces', group_by: ['ServiceName', 'ServiceVersion'] },
];

/** The combinations of `size` columns of `columns`, in lexicographic order of their indexes. */
function combinations(columns: readonly string[], size: number): string[][] {
  if (size === 0) {
    return [[]];
  }
  return columns.flatMap((column, index) =>
    combinations(columns.slice(index + 1), size - 1).map((rest) => [column, ...rest]),
  );
}

/**
 * Every grouping that `--groupings` can select, in selection order: the
 * {@link DEFAULT_GROUPINGS}, then the other combinations of one to three
 * {@link GROUP_COLUMNS} of each source, alternating between the sources.
 */
export const THRESHOLD_GROUPINGS: readonly ThresholdGrouping[] = (() => {
  const listed = new Set(DEFAULT_GROUPINGS.map((grouping) => JSON.stringify(grouping)));
  const bySource = (['traces', 'entry_requests'] as const).map((from) =>
    [1, 2, 3]
      .flatMap((size) => combinations(GROUP_COLUMNS[from], size))
      .map((columns): ThresholdGrouping => ({
        from,
        group_by: columns.length === 1 ? columns[0]! : columns,
      }))
      .filter((grouping) => !listed.has(JSON.stringify(grouping))),
  );
  const alternating: ThresholdGrouping[] = [];
  for (let index = 0; index < Math.max(...bySource.map((list) => list.length)); index++) {
    for (const list of bySource) {
      if (index < list.length) {
        alternating.push(list[index]!);
      }
    }
  }
  return [...DEFAULT_GROUPINGS, ...alternating];
})();

/**
 * The `group_by` values of each source among the first `count` entries of
 * {@link THRESHOLD_GROUPINGS}. Both sources need one, so `count` is at
 * least 2.
 */
export function thresholdGroupings(count: number): Record<Reading['from'], (string | string[])[]> {
  if (!Number.isInteger(count) || count < 2 || count > THRESHOLD_GROUPINGS.length) {
    throw new Error(
      `--groupings must be an integer from 2 to ${THRESHOLD_GROUPINGS.length}, got ${count}`,
    );
  }
  const groupings: Record<Reading['from'], (string | string[])[]> = {
    traces: [],
    entry_requests: [],
  };
  for (const { from, group_by } of THRESHOLD_GROUPINGS.slice(0, count)) {
    groupings[from].push(group_by);
  }
  return groupings;
}

/** A `where` clause of zero to two filters, combined with `base` when given. */
function filters(draw: Draw, context: Context, base: string | undefined): string | undefined {
  const { services } = context;
  const candidates = [
    () => `ServiceName = '${draw.pick(services)}'`,
    () =>
      `ServiceName IN (${draw
        .sample(services, draw.integer(2, 5))
        .map((service) => `'${service}'`)
        .join(', ')})`,
    () => `ServiceName != '${draw.pick(services)}'`,
    () => `SpanName != 'operation-${draw.integer(0, 3)}'`,
    () => `DurationMs > ${draw.integer(1, 50) * 10}`,
  ];
  const parts = [base, ...draw.sample(candidates, draw.integer(0, 2)).map((make) => make())];
  const where = parts.filter((part) => part !== undefined).join(' AND ');
  return where === '' ? undefined : where;
}

/** An operand range for a scale: the first entry bounds `critical`, the second `warning`, the third `info`. */
const RANGES: Record<Reading['scale'], readonly [number, number][]> = {
  ratio: [
    [0.15, 0.5],
    [0.02, 0.15],
    [0.005, 0.02],
  ],
  milliseconds: [
    [800, 3000],
    [250, 800],
    [100, 250],
  ],
  count: [
    [500, 5000],
    [100, 500],
    [20, 100],
  ],
};

/** Levels as SQL predicates over the detection's output row. */
type PredicateLevels = NonNullable<DetectionChanges['alert']>['levels'];

/** One to three threshold levels with drawn operands, some with hysteresis or bands. */
function thresholdLevels(
  draw: Draw,
  scale: Reading['scale'],
): NonNullable<DetectionThreshold['alert']>['levels'] {
  const names = draw.sample(['critical', 'warning', 'info'] as const, draw.integer(1, 3));
  const below = scale === 'count' && draw.chance(0.3);
  const levels: NonNullable<DetectionThreshold['alert']>['levels'] = {};
  for (const name of names) {
    const range = RANGES[scale][name === 'critical' ? 0 : name === 'warning' ? 1 : 2]!;
    const operand = below ? draw.number(1, range[0]) : draw.number(range[0], range[1]);
    const shape = draw.next();
    if (shape < 0.6) {
      levels[name] = below ? { below: operand } : { above: operand };
    } else if (shape < 0.85) {
      levels[name] = {
        enter: below ? { below: operand } : { above: operand },
        leave: below
          ? { above: Number((operand * 1.5).toPrecision(3)) }
          : { below: Number((operand * 0.6).toPrecision(3)) },
      };
    } else if (shape < 0.95) {
      levels[name] = { outside: [Number((range[0] / 4).toPrecision(3)), operand] };
    } else {
      levels[name] = { between: [operand, Number((operand * 4).toPrecision(3))] };
    }
  }
  return levels;
}

/** The lifecycle fields shared by the stateful alert blocks: `for`, `no_data`, `limit`, `body`, `emit`. */
function lifecycle(
  draw: Draw,
  context: Context,
  grouped: boolean,
): Omit<AuthoredAlertStateDefinition<never>, 'levels'> {
  const forms = [
    () => undefined,
    () => undefined,
    () => draw.integer(2, 4),
    () => draw.pick(['10m', '15m', '30m']),
    () => ({ up: draw.integer(2, 3), down: draw.pick(['5m', '10m']) }),
  ];
  const persistence = draw.pick(forms)();
  return {
    ...(persistence !== undefined && { for: persistence }),
    ...(draw.chance(0.2) && { no_data: 'hold' as const }),
    ...(grouped && draw.chance(0.3) && { limit: draw.pick([50, 100, 200]) }),
    ...(draw.chance(0.15) && {
      body: {
        literal: `Rule ${context.index} crossed its threshold; see runbook ${draw.integer(1, 40)}`,
      },
    }),
    ...alertEmit(draw),
  };
}

/** Varies `alert.emit`: the defaults, no output, or authored log records. */
function alertEmit(draw: Draw): Pick<AuthoredAlertStateDefinition<never>, 'emit'> {
  const roll = draw.next();
  if (roll < 0.7) {
    return {};
  }
  if (roll < 0.8) {
    return { emit: false };
  }
  if (roll < 0.9) {
    return { emit: { log: { severity: draw.pick(['warn', 'error'] as const) } } };
  }
  return { emit: [{ log: { event_name: `fleet.alert.${draw.integer(0, 9)}` } }] };
}

/** Varies the detector `emit`: the defaults, no output, a log record, or a gauge of the reading. */
function detectorEmit(draw: Draw, context: Context): { emit?: boolean | ExprEmitProps } {
  const roll = draw.next();
  if (roll < 0.7) {
    return {};
  }
  if (roll < 0.8) {
    return { emit: false };
  }
  if (roll < 0.9) {
    return { emit: { log: {} } };
  }
  return { emit: { metric_gauge: { name: `fleet.rule_${context.index}.value`, value: 'value' } } };
}

/** Attributes, resource attributes, and recommendations, drawn per workflow. */
function annotations(
  draw: Draw,
  groupBy: string | string[] | undefined,
): Pick<DetectionThreshold, 'attributes' | 'resource_attributes' | 'recommend'> {
  const byService =
    groupBy === 'ServiceName' || (Array.isArray(groupBy) && groupBy[0] === 'ServiceName');
  const attributes: Record<string, EmitValue> = {};
  if (draw.chance(0.5)) {
    attributes['rule.team'] = { literal: `team-${draw.integer(0, 24)}` };
  }
  if (draw.chance(0.2)) {
    attributes['rule.tier'] = draw.integer(1, 3);
  }
  return {
    ...(Object.keys(attributes).length > 0 && { attributes }),
    ...(byService &&
      draw.chance(0.8) && { resource_attributes: { 'service.name': { sql: 'ServiceName' } } }),
    ...(draw.chance(0.1) && {
      recommend: {
        title: {
          literal: draw.pick(['Check recent deploys', 'Scale the service', 'Open the runbook']),
        },
        body: { literal: `Runbook section ${draw.integer(1, 60)}` },
      },
    }),
  };
}

function threshold(draw: Draw, context: Context, grouped: boolean): DetectionThreshold {
  const reading = draw.pick(READINGS);
  const groupBy = grouped ? draw.pick(context.groupings[reading.from]) : undefined;
  const where = filters(draw, context, reading.where);
  return {
    from: reading.from,
    ...(where !== undefined && { where }),
    ...(groupBy !== undefined && { group_by: groupBy }),
    value: reading.value,
    ...(reading.volume !== undefined &&
      draw.chance(0.7) && { require: `${reading.volume} >= ${draw.integer(5, 100)}` }),
    alert: { levels: thresholdLevels(draw, reading.scale), ...lifecycle(draw, context, grouped) },
    ...annotations(draw, groupBy),
    ...detectorEmit(draw, context),
  };
}

const CHANGE_VALUES = [
  { value: 'count()', fill: 0 },
  { value: 'quantile(0.95)(DurationMs)' },
  { value: 'avg(DurationMs)' },
  { value: 'EntryErrorRate' },
] as const;

function changes(draw: Draw, context: Context): DetectionChanges {
  const reading = draw.pick(CHANGE_VALUES);
  const groupBy = draw.pick([undefined, 'ServiceName', ['ServiceName', 'SpanName']]);
  const where = filters(draw, context, 'IsEntrySpan');
  const magnitude = draw.integer(2, 4);
  const interval = draw.pick([undefined, '5m', '10m', '15m']);
  const levels: PredicateLevels = {};
  if (draw.chance(0.5)) {
    levels.critical = `change_direction = 'up' AND change_magnitude >= ${magnitude + draw.integer(1, 2)}`;
  }
  levels.warning = `change_direction = 'up' AND change_magnitude >= ${magnitude}`;
  if (draw.chance(0.3)) {
    levels.info = `change_direction = 'down'`;
  }
  return {
    from: 'traces',
    ...(where !== undefined && { where }),
    ...(groupBy !== undefined && { group_by: groupBy }),
    value: reading.value,
    ...('fill' in reading && { fill: reading.fill }),
    ...(interval !== undefined && { interval }),
    window: draw.pick(['6h', '12h', '24h']),
    kinds: draw.pick([['step'], ['spike'], ['step', 'spike']] as const).slice(),
    min_magnitude: magnitude,
    ...(draw.chance(0.75) && {
      alert: {
        levels,
        ...(draw.chance(0.3) && { limit: draw.pick([20, 50, 100]) }),
        ...alertEmit(draw),
      },
    }),
    ...annotations(draw, groupBy),
    ...detectorEmit(draw, context),
  };
}

const IDENTITIES = [
  { from: 'traces', group_by: 'ServiceName' },
  { from: 'traces', group_by: ['ServiceName', 'SpanName'] },
  { from: 'traces', group_by: ['ServiceName', 'ServiceVersion'] },
  { from: 'traces', group_by: ['ServiceName', 'StatusCode'] },
  { from: 'entry_requests', group_by: ['ServiceName', 'Operation'] },
] as const;

function appears(draw: Draw, context: Context): DetectionAppears {
  const identity = draw.pick(IDENTITIES);
  const groupBy =
    typeof identity.group_by === 'string' ? identity.group_by : [...identity.group_by];
  const where = filters(draw, context, undefined);
  const alert = draw.pick([
    undefined,
    { levels: { info: '1' } },
    { levels: { warning: '1' }, limit: draw.pick([50, 100, 200]) },
    { for: draw.integer(2, 3), levels: { info: '1' } },
  ]);
  return {
    from: identity.from,
    ...(where !== undefined && { where }),
    group_by: groupBy,
    remember: draw.pick(['12h', '1d', '2d', 48, 96]),
    initialization: draw.pick([
      { max_source_range: '6h' },
      { max_source_range: '12h' },
      { batch: false },
    ]),
    ...(alert !== undefined && { alert: { ...alert, ...alertEmit(draw) } }),
    ...annotations(draw, groupBy),
    ...detectorEmit(draw, context),
  };
}

function burnRate(draw: Draw, context: Context): DetectionBurnRate {
  const groupBy = draw.pick([undefined, 'ServiceName', 'ServiceName']);
  const where = filters(draw, context, "ServiceName != ''");
  const objective = draw.pick([95, 99, 99.5, 99.9, 99.95]);
  const alert = draw.pick<DetectionBurnRate['alert']>([
    true,
    true,
    false,
    {
      levels: {
        critical: `burn_long_1 >= ${draw.number(10, 16)} AND burn_short_1 >= ${draw.number(10, 16)}`,
        warning: `burn_long_3 >= ${draw.number(2, 4)} AND burn_short_3 >= ${draw.number(2, 4)}`,
      },
      ...(draw.chance(0.5) && { for: draw.integer(2, 3) }),
    },
  ]);
  return {
    from: 'traces',
    ...(where !== undefined && { where }),
    ...(groupBy !== undefined && { group_by: groupBy }),
    sli: 'EntryAvailability',
    objective,
    window: draw.pick(['1d', '3d', '7d']),
    alert,
    ...annotations(draw, groupBy),
  };
}

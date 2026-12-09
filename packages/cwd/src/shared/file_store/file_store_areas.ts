import type { FileScope } from '../file_layer/file_layer.ts';
import { compilePathPattern, createPathMatcher } from '../file_system/path_pattern.ts';
import { InvalidFileStoreRetentionError } from './file_store_area_errors.ts';
import { InvalidFileStoreAreaIDError } from './invalid_file_store_area_id_error.ts';

/**
 * Declared policy for a path family of unversioned data — the unit at
 * which retention and indexing are decided. The structure (which patterns
 * exist, what anchors them, whether they index) is declared in code by the
 * feature that owns the paths; the retention *durations* are deployment
 * policy, tunable via the `workflows` config and resolved through
 * {@link resolveFileStoreAreas}.
 */
export interface FileStoreArea {
  /** Stable snake_case identity, unique within a store and independent of retention or pattern edits. */
  readonly id: string;
  /** Supported file-store path pattern that selects the area. */
  pattern: string;
  /** Retention for matching rows. Required so no area inherits unbounded growth by omission. */
  retention: FileStoreAreaRetention;
  /**
   * Whether matching contents populate the full-text index. `false`
   * for machine-written data: journal checkpoints are `.json`, which would
   * otherwise be indexed like any authored file.
   */
  indexed: boolean;
  /**
   * `atomic` makes `ifMatch` and `ifAbsent` compare-and-swap, for small files
   * that several instances replace concurrently. `eventual` checks a condition
   * before the write and does not serialize concurrent writers.
   */
  consistency: FileStoreAreaConsistency;
}

type FileStoreAreaConsistency = 'eventual' | 'atomic';

type FileStoreAreaRetention = { forever: {} } | { expire_after: { days: number } };

const DEFAULT_RUN_RETENTION_DAYS = 30;
const DEFAULT_SCHEDULE_STATE_RETENTION_DAYS = 90;

export const FILE_STORE_SCHEMA_PATH_PREFIX = '.shared/schema/';

/** Retention for legacy run directories; current execution creates none. */
export const WORKFLOW_RUNS_AREA: FileStoreArea = {
  id: 'workflow_runs',
  pattern: '**/.shared/workflows/*/*/runs/**',
  retention: { expire_after: { days: DEFAULT_RUN_RETENTION_DAYS } },
  indexed: false,
  consistency: 'eventual',
};

/** Current occurrence and state-pointer records for single-process file-backed scheduling. */
export const WORKFLOW_SCHEDULE_STATE_AREA: FileStoreArea = {
  id: 'workflow_schedule_state',
  pattern: '**/.shared/workflows/*/*/schedule.json',
  retention: { expire_after: { days: DEFAULT_SCHEDULE_STATE_RETENTION_DAYS } },
  indexed: false,
  consistency: 'atomic',
};

/** Immutable current-state payloads with age-based retention. */
export const WORKFLOW_STATE_AREA: FileStoreArea = {
  id: 'workflow_state',
  pattern: '**/.shared/workflows/*/*/state*',
  retention: { expire_after: { days: DEFAULT_SCHEDULE_STATE_RETENTION_DAYS } },
  indexed: false,
  consistency: 'eventual',
};

/**
 * Reserved paths for detector payloads retained until explicit deployment cleanup.
 * Keeping the area preserves their file-store classification; workflows do not write here.
 */
export const WORKFLOW_DATA_AREA: FileStoreArea = {
  id: 'workflow_data',
  pattern: '**/.shared/workflows/*/*/data/**',
  retention: { forever: {} },
  indexed: false,
  consistency: 'eventual',
};

/**
 * The store's own schema marker — which schema version and area policy the
 * deployment's tables carry, written by the instance that applied them (see
 * `upgradeFileStoreSchema` in `@noemata/clickhouse`). One tiny file that must
 * never expire: its absence is what makes every instance claim the upgrade.
 */
export const FILE_STORE_SCHEMA_AREA: FileStoreArea = {
  id: 'file_store_schema',
  pattern: `${FILE_STORE_SCHEMA_PATH_PREFIX}**`,
  retention: { forever: {} },
  indexed: false,
  consistency: 'eventual',
};

/** The pointer to the serving deployment revision, replaced by compare-and-swap. */
export const DEPLOYMENT_HEAD_AREA: FileStoreArea = {
  id: 'deployment_head',
  pattern: '.shared/deployment/head.json',
  retention: { forever: {} },
  indexed: false,
  consistency: 'atomic',
};

/** Immutable deployment revision files, one per revision id. */
export const DEPLOYMENT_REVISIONS_AREA: FileStoreArea = {
  id: 'deployment_revisions',
  pattern: '.shared/deployment/revisions/*.json',
  retention: { forever: {} },
  indexed: false,
  consistency: 'eventual',
};

/** Stores one resource ledger file per physical table. */
export const RESOURCE_LEDGER_AREA: FileStoreArea = {
  id: 'resource_ledger',
  pattern: '.shared/resources/*.json',
  retention: { forever: {} },
  indexed: false,
  consistency: 'eventual',
};

/**
 * The system areas every store applies, at their default retentions.
 * Deployments with a `workflows` retention config resolve their list through
 * {@link resolveFileStoreAreas} instead.
 */
export const DEFAULT_FILE_STORE_AREAS: readonly FileStoreArea[] = [
  FILE_STORE_SCHEMA_AREA,
  WORKFLOW_RUNS_AREA,
  WORKFLOW_SCHEDULE_STATE_AREA,
  WORKFLOW_STATE_AREA,
  WORKFLOW_DATA_AREA,
  DEPLOYMENT_HEAD_AREA,
  DEPLOYMENT_REVISIONS_AREA,
  RESOURCE_LEDGER_AREA,
];

/**
 * The paths that belong to `area` among `areas`: its pattern without the
 * patterns of the areas declared before it, because a path belongs to the
 * first area whose pattern matches it (`areaForPath`).
 */
export function areaScope(areas: readonly FileStoreArea[], area: FileStoreArea): FileScope {
  const index = areas.findIndex((candidate) => candidate.id === area.id);
  return {
    patterns: [area.pattern],
    exclude: areas.slice(0, index === -1 ? 0 : index).map((earlier) => earlier.pattern),
  };
}

/**
 * The retention fields of the authored `workflows` config (`noemata.json` and
 * the server config), read here by name so the server and the CLI resolve
 * from the same keys without a mapping layer. `@noemata/specs` owns the
 * authored schema; a consumer that holds both types asserts they agree.
 */
export interface WorkflowRetentionConfig {
  run_retention_days?: number;
  /** Idle retention for schedule cursors and carried workflow state alike. */
  schedule_state_retention_days?: number;
}

export const WORKFLOW_RETENTION_KEYS = [
  'run_retention_days',
  'schedule_state_retention_days',
] as const satisfies readonly (keyof WorkflowRetentionConfig)[];

/** The area list with deployment-configured retention applied; absent fields keep the defaults. */
export function resolveFileStoreAreas(config: WorkflowRetentionConfig = {}): FileStoreArea[] {
  return [
    FILE_STORE_SCHEMA_AREA,
    withRetentionDays(WORKFLOW_RUNS_AREA, config.run_retention_days, 'run_retention_days'),
    withRetentionDays(
      WORKFLOW_SCHEDULE_STATE_AREA,
      config.schedule_state_retention_days,
      'schedule_state_retention_days',
    ),
    withRetentionDays(
      WORKFLOW_STATE_AREA,
      config.schedule_state_retention_days,
      'schedule_state_retention_days',
    ),
    WORKFLOW_DATA_AREA,
    DEPLOYMENT_HEAD_AREA,
    DEPLOYMENT_REVISIONS_AREA,
    RESOURCE_LEDGER_AREA,
  ];
}

/**
 * The one validation both retention paths pass through — the DB store's TTL
 * clauses and the disk prune — so a hand-edited server config cannot reach
 * either with a zero, negative, or fractional retention (a `0` would prune
 * the runs executing right now).
 */
export function assertFileStoreArea(area: FileStoreArea): void {
  if (!/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(area.id)) {
    throw new InvalidFileStoreAreaIDError(area.id, 'expected a nonempty snake_case identifier');
  }
  compilePathPattern(area.pattern);
  if ('expire_after' in area.retention) {
    assertRetentionDays(area.retention.expire_after.days, `Area "${area.pattern}" retention`);
  }
}

/** Validate area policies and reject duplicate identities before opening a store. */
export function assertFileStoreAreas(areas: readonly FileStoreArea[]): void {
  const ids = new Set<string>();
  for (const area of areas) {
    assertFileStoreArea(area);
    if (ids.has(area.id)) {
      throw new InvalidFileStoreAreaIDError(area.id, 'duplicate identifier');
    }
    ids.add(area.id);
  }
}

function assertRetentionDays(days: unknown, subject: string): asserts days is number {
  if (typeof days !== 'number' || !Number.isInteger(days) || days <= 0) {
    throw new InvalidFileStoreRetentionError(subject, days);
  }
}

function withRetentionDays(
  area: FileStoreArea,
  days: number | undefined,
  field: keyof WorkflowRetentionConfig,
): FileStoreArea {
  if (days === undefined) {
    return area;
  }
  assertRetentionDays(days, `workflows.${field}`);
  return { ...area, retention: { expire_after: { days } } };
}

const AREA_MATCHERS = new WeakMap<FileStoreArea, (path: string) => boolean>();

/** The area covering `path`, or `null`. The first matching pattern wins. */
export function areaForPath(areas: readonly FileStoreArea[], path: string): FileStoreArea | null {
  return areas.find((area) => matcherForArea(area)(path)) ?? null;
}

function matcherForArea(area: FileStoreArea): (path: string) => boolean {
  const cached = AREA_MATCHERS.get(area);
  if (cached) {
    return cached;
  }
  compilePathPattern(area.pattern);
  const matcher = createPathMatcher({ patterns: [area.pattern] });
  AREA_MATCHERS.set(area, matcher);
  return matcher;
}

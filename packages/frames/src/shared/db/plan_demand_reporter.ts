import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { captureJSON, capturesStatements } from '@noemata/telemetry';
import { ATTR_NOEMATA_DB_PLAN_ID, EVENT_NOEMATA_DB_PLAN_DEMAND } from '@noemata/telemetry/semconv';
import type { CompileResources } from './compile_resources.ts';
import { planDemandRecord } from './plan_demand_record.ts';
import type { PreparedStatement } from './prepared_statement.ts';
import type { QueryPlan } from './query_plan.ts';

/**
 * The time that {@link PlanDemandReporter.time} returns while the statement
 * capture mode is `none`. It is earlier than every report time, so no
 * prepared statement is due.
 */
export const NO_REPORT_TIME = -1;

/**
 * The report time of a `PreparedShape` whose plan the engine has not
 * reported (`PreparedShape.demandReportAt`). Every time of the clock is
 * later, so the engine reports the plan when it first prepares it.
 */
export const UNREPORTED = 0;

/**
 * The report time of a `PreparedShape` whose plan has no record: its compile
 * recorded no level, or its record exceeds {@link PLAN_DEMAND_MAX_LENGTH}. No
 * time of the clock is later, so an instance statement serves every
 * occurrence from the shape.
 */
const NO_DEMAND_REPORT = Infinity;

/** The longest body, in characters, of a plan demand record; a longer record is not emitted. */
export const PLAN_DEMAND_MAX_LENGTH = 32_768;

const HOUR_MS = 3_600_000;

/** The instrumentation scope of the plan demand records. */
const SCOPE = '@noemata/frames';

/**
 * Emits the `noemata.db.plan_demand` log record of each plan an engine plans
 * or prepares (`planDemandRecord`), at most once per hour. Under the
 * statement capture mode `none` it emits nothing. A compile without a level
 * that reads a single view table emits nothing.
 *
 * {@link prepared} reports the plan of a prepared statement when the engine
 * first prepares it. Later reports are one hour apart, at an offset into the
 * hour that the plan ID fixes ({@link nextReportTime}), so the plans an
 * engine prepared together are reported again over the hour and not
 * together. The statement's shape holds the plan's next report time
 * (`PreparedShape.demandReportAt`). An instance statement whose shape is due
 * compiles and prepares again (`InstanceStatement.plan`), and
 * {@link prepared} reports that compile.
 *
 * A plan without a prepared statement is reported when {@link planned} first
 * sees it in an hour.
 */
export class PlanDemandReporter implements Disposable {
  readonly #now: () => number;
  readonly #dialect: QueryDialect;
  /**
   * The IDs of the plans {@link planned} reported in {@link #plannedHour}.
   *
   * This is a cache. Its key is the plan ID. Its bound is the number of
   * distinct plans the engine planned without preparing within one hour.
   * The reporter owns it: it is cleared when the hour changes and released
   * with the engine.
   */
  readonly #planned = new Set<string>();
  /** The hour of the IDs in {@link #planned}, in epoch hours; `-1` before the first. */
  #plannedHour = -1;

  /** `now` is the engine's clock, in epoch milliseconds; `dialect` renders the records. */
  constructor(now: () => number, dialect: QueryDialect) {
    this.#now = now;
    this.#dialect = dialect;
  }

  /**
   * The time of the engine's clock, in epoch milliseconds, or
   * {@link NO_REPORT_TIME} under the statement capture mode `none`.
   */
  time(): number {
    return capturesStatements() ? this.#now() : NO_REPORT_TIME;
  }

  /**
   * Reports the plan of `statement`, which `resources`' compile prepared,
   * when its shape is due, and sets the shape's next report time: the plan's
   * first report time that is at least one hour after its first report, and
   * the following report time after each later report. A plan without a
   * record gets {@link NO_DEMAND_REPORT}.
   */
  prepared(statement: PreparedStatement, resources: CompileResources): void {
    const now = this.time();
    const { shape } = statement;
    if (now >= shape.demandReportAt) {
      if (resources.levelTables.length === 0 || !this.#emit(shape.id, resources)) {
        shape.demandReportAt = NO_DEMAND_REPORT;
      } else {
        const first = shape.demandReportAt === UNREPORTED;
        shape.demandReportAt = nextReportTime(shape.id, first ? now + HOUR_MS : now);
      }
    }
  }

  /** Reports `plan`, which `resources`' compile planned, unless it was reported in the current hour. */
  planned(plan: QueryPlan, resources: CompileResources): void {
    if (resources.levelTables.length === 0) {
      return;
    }
    const now = this.time();
    if (now !== NO_REPORT_TIME) {
      const hour = Math.floor(now / HOUR_MS);
      const planned = this.#planned;
      if (hour !== this.#plannedHour) {
        planned.clear();
        this.#plannedHour = hour;
      }
      const { id } = plan;
      if (!planned.has(id)) {
        planned.add(id);
        this.#emit(id, resources);
      }
    }
  }

  /**
   * Emits the record of the plan `id` from the levels `resources` recorded.
   * Returns whether the plan has a record: `false` for a record longer than
   * {@link PLAN_DEMAND_MAX_LENGTH}.
   */
  #emit(id: string, resources: CompileResources): boolean {
    const body = captureJSON(
      planDemandRecord(id, resources, this.#dialect),
      PLAN_DEMAND_MAX_LENGTH,
    );
    if (body === undefined) {
      return false;
    }
    logs.getLogger(SCOPE).emit({
      timestamp: this.#now(),
      severityNumber: SeverityNumber.INFO,
      severityText: 'INFO',
      eventName: EVENT_NOEMATA_DB_PLAN_DEMAND,
      body,
      attributes: { [ATTR_NOEMATA_DB_PLAN_ID]: id },
    });
    return true;
  }

  /** Releases the plan IDs reported in the current hour. */
  [Symbol.dispose](): void {
    this.#planned.clear();
  }
}

/**
 * The first report time of the plan `id` after `time`, in epoch milliseconds.
 * The report times of a plan are one hour apart, at the offset into the hour
 * that the first 32 bits of the plan ID give.
 */
export function nextReportTime(id: string, time: number): number {
  const offset = Number.parseInt(id.slice(0, 8), 16) % HOUR_MS;
  return time - ((time - offset) % HOUR_MS) + HOUR_MS;
}

import type { InstalledRollup } from '@noemata/db/resources/installed_resources.ts';
import type { ResourceUse } from '@noemata/db/resources/resource_use.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import type { LevelDemandRefusal } from '@noemata/sql/compile/level_demand.ts';
import type { LevelTableRead } from '@noemata/sql/compile/level_table_read.ts';
import type { LevelTableReplacement } from '@noemata/sql/compile/level_table_replacement.ts';
import type { CompileRoute } from './compile_route.ts';
import type { PlanCompilation } from './plan_compilation.ts';
import type { RollupWindow } from './resources/rollup_eligibility.ts';
import {
  matchRollup,
  RollupMatchRefusal,
  type RollupLevel,
  type RollupMatchResult,
} from './resources/rollup_match.ts';
import type { InstalledRollupDeclaration } from './resources/rollup_tables.ts';
import { RollupDecision } from './resources/rollup_route.ts';
import type { JoinedStoredColumn, StoredColumnJoin } from './resources/stored_column_join.ts';
import type { TableSpecs } from './table_specs.ts';

/**
 * Rollup match details for one level, including the selected route and the
 * data used to report refusals for other installed rollups.
 */
export interface RoutedLevel {
  /** The route, or `null` for a level whose match refused every installed rollup. */
  readonly route: CompileRoute | null;
  readonly window: RollupWindow | null;
  readonly interval: TimeInterval | null;
  readonly nowMs: number;
  /** The declarations that own an installed rollup of the level's table. */
  readonly declarations: readonly InstalledRollupDeclaration[];
  /** The refusal of the level's demand, which refuses every declaration, or the level. */
  readonly level: { readonly refusal: LevelDemandRefusal } | { readonly matching: RollupLevel };
  /**
   * The match of each declaration whose names answer the level, by the
   * index of the declaration; `null` when no declaration's names answer.
   */
  readonly results: readonly (RollupMatchResult | undefined)[] | null;
}

/**
 * Records resource reads and skipped rollups for one compile. The `uses`
 * getter builds the report on demand.
 */
export class CompileResources {
  /** The routed levels, created on the first record. */
  #levels: RoutedLevel[] | undefined;
  /**
   * The table specs with stored columns the compile read, with the alias
   * and physical table of each, and whether a rollup read replaced them;
   * created on the first record.
   */
  #tables: StoredColumnRead[] | undefined;
  /** The levels that read joined expressions they write as stored columns; created on the first record. */
  #levelReads: StoredColumnLevelRead[] | undefined;
  /** See {@link levelTables}; created on the first record. */
  #levelTables: LevelTableRead[] | undefined;
  /** See {@link levelPlan}. */
  #levelPlan: PlanCompilation | undefined;
  /**
   * Names reached from each projected view table, recorded on first use.
   */
  #reached: { readonly alias: string; readonly names: ReadonlySet<string> }[] | undefined;
  /** Whether {@link release} ran. */
  #released = false;

  /**
   * Levels that read one view table, in compile order; cleared by
   * {@link release}.
   */
  get levelTables(): readonly LevelTableRead[] {
    return this.#levelTables ?? NO_LEVEL_TABLES;
  }

  /** Plan compilation associated with {@link levelTables}, if any. */
  get levelPlan(): PlanCompilation | undefined {
    return this.#levelPlan;
  }

  /** Records a level that reads one view table in `plan`. */
  levelTable(read: LevelTableRead, plan: PlanCompilation): void {
    (this.#levelTables ??= []).push(read);
    this.#levelPlan = plan;
  }

  /**
   * Clears the plan-demand levels and reached names before the engine retains
   * the compile's resources in a plan. Call this when planning or preparing a
   * compile. The `uses` getter throws after release.
   */
  release(): void {
    this.#levelTables = undefined;
    this.#levelPlan = undefined;
    this.#reached = undefined;
    this.#released = true;
  }

  /**
   * Whether the compile recorded a rollup level, a table with stored columns,
   * or a level that reads stored columns. When it is `false`, {@link uses} is
   * empty.
   */
  get recorded(): boolean {
    return (
      this.#levels !== undefined || this.#tables !== undefined || this.#levelReads !== undefined
    );
  }

  /** Records that a level projecting the view table `alias` reaches `names`. */
  reached(alias: string, names: ReadonlySet<string>): void {
    (this.#reached ??= []).push({ alias, names });
  }

  /** Records a level that the compile matched with rollups. */
  level(level: RoutedLevel): void {
    (this.#levels ??= []).push(level);
  }

  /** Records that the compile read `specs` for the view table `alias` of the physical table `table`. */
  table(specs: TableSpecs, alias: string, table: string): void {
    if (specs.storedColumns === null) {
      return;
    }
    const tables = (this.#tables ??= []);
    if (!tables.some((entry) => entry.specs === specs)) {
      tables.push({ specs, alias, table, replaced: false });
    }
  }

  /**
   * Records a level that reads the physical table `table` through `join`,
   * whose rewrite `replacement` lists the internal row scalars it read
   * (`LevelTableReplacement.read`).
   */
  levelRead(join: StoredColumnJoin, table: string, replacement: LevelTableReplacement): void {
    (this.#levelReads ??= []).push({ join, table, replacement });
  }

  /** Records that a level read a rollup in place of the view table `alias`. */
  replaced(alias: string): void {
    for (const entry of this.#tables ?? []) {
      if (entry.alias === alias) {
        entry.replaced = true;
      }
    }
  }

  /**
   * Returns the resources read or skipped by the compile. Includes the chosen
   * rollup and refusals for other installed rollups, stored columns used by
   * table predicates and reached scalars, and columns read through rewritten
   * level expressions. Each table and column appears once.
   */
  get uses(): readonly ResourceUse[] {
    if (this.#released) {
      throw new TypeError('The resource uses of a compile are read before the engine plans it.');
    }
    const uses: ResourceUse[] = [];
    for (const level of this.#levels ?? []) {
      skippedUses(level, uses);
      const { route } = level;
      if (route === null) {
        continue;
      }
      const decision = RollupDecision.decide(
        route.candidates,
        level.window,
        level.interval,
        level.nowMs,
      );
      if ('rollup' in decision.route) {
        const { index, edges } = decision.route.rollup;
        const read = route.candidates[index]!;
        uses.push({
          rollup: {
            table: read.table,
            name: read.name,
            grainMs: read.grainMs,
            owner: read.owner,
            edges,
          },
        });
      }
      for (const skipped of decision.skipped()) {
        const installed = route.candidates[skipped.index]!;
        uses.push(skippedUse(installed, skipped.code, skipped.reason));
      }
    }
    // The stored columns read, by physical table and column name.
    const columns = new Map<string, Map<string, JoinedStoredColumn>>();
    const add = (table: string, stored: JoinedStoredColumn) => {
      let read = columns.get(table);
      if (read === undefined) {
        read = new Map();
        columns.set(table, read);
      }
      if (!read.has(stored.column.name)) {
        read.set(stored.column.name, stored);
      }
    };
    for (const { specs, alias, table, replaced } of this.#tables ?? []) {
      const reached = this.#reached?.filter((entry) => entry.alias === alias) ?? [];
      if (replaced || reached.length === 0) {
        continue;
      }
      const substitution = specs.storedColumns!;
      for (const stored of substitution.whereReads) {
        add(table, stored);
      }
      for (const [name, scalar] of substitution.reads) {
        if (reached.some((entry) => entry.names.has(name))) {
          for (const stored of scalar) {
            add(table, stored);
          }
        }
      }
    }
    for (const { join, table, replacement } of this.#levelReads ?? []) {
      for (const name of replacement.read) {
        add(table, join.columns.get(name)!);
      }
    }
    for (const [table, read] of columns) {
      for (const { column } of read.values()) {
        const { owner } = column;
        uses.push({
          stored_column: {
            table,
            column: column.name,
            owner:
              owner === null ? null : { declaration: owner.declaration, frame_id: owner.frame_id },
          },
        });
      }
    }
    return uses;
  }
}

/** A level that reads joined stored-column expressions it writes; see {@link CompileResources.levelRead}. */
interface StoredColumnLevelRead {
  readonly join: StoredColumnJoin;
  readonly table: string;
  readonly replacement: LevelTableReplacement;
}

/** A table spec with stored columns that a compile read, and whether a rollup read replaced it. */
interface StoredColumnRead {
  readonly specs: TableSpecs;
  readonly alias: string;
  readonly table: string;
  replaced: boolean;
}

/** Adds the refusal of each installed rollup that the match of `level` refused to `uses`. */
function skippedUses(level: RoutedLevel, uses: ResourceUse[]): void {
  const { declarations } = level;
  for (let index = 0; index < declarations.length; index++) {
    const declaration = declarations[index]!;
    let refusal: RollupMatchRefusal;
    if ('refusal' in level.level) {
      refusal = RollupMatchRefusal.ofDemand(level.level.refusal);
    } else {
      const result = level.results?.[index] ?? matchRollup(level.level.matching, declaration);
      if ('match' in result) {
        for (const skipped of result.match.skipped) {
          uses.push(skippedUse(skipped.installed, skipped.refusal.code, skipped.refusal.reason));
        }
        continue;
      }
      refusal = result.refusal;
    }
    for (const installed of declaration.installed) {
      uses.push(skippedUse(installed, refusal.code, refusal.reason));
    }
  }
}

function skippedUse(
  installed: InstalledRollup,
  code: Extract<ResourceUse, { skipped_rollup: unknown }>['skipped_rollup']['code'],
  reason: string,
): ResourceUse {
  return { skipped_rollup: { name: installed.name, code, reason } };
}

const NO_LEVEL_TABLES: readonly LevelTableRead[] = [];

/** The resources of a compile that read no resource, such as an inline statement. */
export const NO_COMPILE_RESOURCES = new CompileResources();

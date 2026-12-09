import type { InMemoryValueType } from '../plan/in_memory_type.ts';
import type { InMemorySchema, StatementPlan } from '../plan/query_plan.ts';
import { ASTFragment } from '../ast/ast_fragment.ts';
import type { StatementAST } from '../ast/statement_ast.ts';
import { ASTRegion } from '../ast/ast_region.ts';

/**
 * Where the compiled statement of a plan came from: `prepared` for the
 * compile of an instance statement that its prepared form keeps, which later
 * matching occurrences execute without compiling, `instance` for another
 * compile of an instance statement, `node` for a statement node that the run
 * built, `inline` for a statement over inline
 * tables only, and `unrecorded` for a plan whose compile the recorder did not
 * see.
 */
export type StatementSource = 'prepared' | 'instance' | 'node' | 'inline' | 'unrecorded';

/** The sources in report order. */
export const STATEMENT_SOURCES: readonly StatementSource[] = [
  'prepared',
  'instance',
  'node',
  'inline',
  'unrecorded',
];

/** One count per {@link StatementSource}. */
export type BySource = Record<StatementSource, number>;

/**
 * Whether `tryInMemoryQuery` sent a statement to the database without calling
 * the engine (`no_inline_tables`, `settings`, `database_tables`), or called
 * `engine.execute` (`executed`). The engine then either ran the statement
 * (`accepted`) or refused it (`refused`).
 */
export type InMemoryRoute =
  'no_inline_tables' | 'settings' | 'database_tables' | 'executed' | 'accepted' | 'refused';

/** The routes in report order. */
export const IN_MEMORY_ROUTES: readonly InMemoryRoute[] = [
  'no_inline_tables',
  'settings',
  'database_tables',
  'executed',
  'accepted',
  'refused',
];

/** Differences from the previous planning of the same statement key on that engine. */
export interface PlanningDifferences {
  /** Plannings equal to the previous planning of their key in every part below. */
  none: number;
  /** The type of a value read: the literal type, or the JavaScript type of a value without one. */
  valueTypes: number;
  /** Whether a value read is present. */
  presence: number;
  /** The schema objects of the input tables. */
  schemas: number;
  /** Of {@link schemas}: equal fields, and the schema intern table was reset since the previous planning. */
  schemasAfterReset: number;
  /** Of {@link schemas}: equal fields in another object, without a reset in between. */
  schemasNewObject: number;
  /** Of {@link schemas}: other inputs or other fields. */
  schemasOtherFields: number;
  /** The settings object. */
  settings: number;
}

/** A statement that the run built and the engine ran, by statement key. */
export interface RunBuiltStatement {
  source: StatementSource;
  executions: number;
  /** The start of the statement's SQL text. */
  sql: string;
}

/** What the kept fragments of one kind of list (`ASTFragment.placeholders` or `readTables`) hold and who reads them. */
export interface KeptListCounts {
  /** Kept fragments composed with a non-empty list of this kind. */
  nonEmpty: number;
  /** The entries of those lists. */
  entries: number;
  /** Reads of a kept fragment's non-empty list by a composition that writes a kept fragment. */
  readsByKept: number;
  /** Reads of a kept fragment's non-empty list by the composition of a statement. */
  readsByStatement: number;
  /** Kept fragments with a non-empty list that no statement composition has read since accounting started. */
  neverReadByStatement: number;
}

/** The counts of one phase. */
export interface EngineCounts {
  /** Statement compiles by source. */
  compiles: BySource;
  /** Calls of `tryInMemoryQuery` by route and source. */
  routes: Record<InMemoryRoute, BySource>;
  /** Compositions of a plan's statement AST: the first of each plan, and each later one after a close. */
  compositions: { first: BySource; again: BySource };
  plannings: {
    /** `planStatementAST` calls of the engine, by the source of the executed plan. */
    bySource: BySource;
    total: number;
    refused: number;
    /** Plannings whose statement key an earlier planning of the same engine had. */
    repeatedKey: number;
    differences: PlanningDifferences;
    /** The field changes of the plannings in `schemasOtherFields`, most plannings first. */
    schemaChanges: { change: string; plannings: number }[];
    /** Resets of the schema intern table in the phase. */
    schemaResets: number;
    /** Distinct statement keys over every engine, at the end of the phase. */
    distinctKeys: number;
    /** Engines that planned, at the end of the phase. */
    engines: number;
  };
  /** Prints of a plan's SQL text, by source, and the printed plans that sent no request to the database. */
  prints: { bySource: BySource; neverToDatabase: number };
  /** Database requests of a plan, by source. */
  databaseRequests: BySource;
  /** Walks of a query node for its tables (`referencedTables`), on any path. */
  tablesWalks: number;
  /** Reads of `FragmentPrograms.kept`: programs found, and programs planned. */
  fragmentPrograms: { found: number; planned: number };
  /**
   * The plans of kept statements (`KeptStatementPlans`): plannings kept, and
   * kept plannings used by an execution without planning; specialized plans
   * that a kept planning caches for its executions' input schemas, and
   * cached plans used by an execution without typing.
   */
  keptPlans: {
    plannings: number;
    planningUses: number;
    cachedPlans: number;
    cachedPlanHits: number;
  };
  /** Kept fragments that a dialect's composer wrote, and their lists of free placeholders and of read tables. */
  keptFragments: { composed: number; placeholders: KeptListCounts; readTables: KeptListCounts };
  /** The statements of the phase that were not prepared and ran in memory, most executions first. */
  runBuilt: RunBuiltStatement[];
  /**
   * The rollup routing work of compiles: walks of a level for the names it
   * demands, matches of a demand with a rollup offer, offers built, plans
   * of the aggregate calls a level writes itself, and definition keys of the
   * row expressions a level writes.
   */
  rollups: Record<RollupWork, number>;
}

/** A step of rollup routing that {@link EngineAccounting.recordRollupWork} counts. */
export type RollupWork = 'demands' | 'matches' | 'offers' | 'inlinePlans' | 'definitionKeys';

/** The run-built statements a report lists. */
const LISTED_STATEMENTS = 20;

/** The characters of SQL text a listed statement keeps. */
const SQL_PREFIX = 240;

/** What a kept plan depends on, from one planning of a statement key. */
interface Signature {
  valueTypes: string;
  presence: string;
  schemas: readonly InMemorySchema[];
  /** The name and fields of each input, as text. */
  fields: readonly (readonly [string, readonly string[]])[];
  /** The schema resets before the planning. */
  resets: number;
  settings: unknown;
}

/** What the recorder knows of a plan. */
interface PlanState {
  source: StatementSource;
  composed: boolean;
  printed: boolean;
  database: boolean;
  /** The statement key of the plan's last planning; `null` until the engine plans it. */
  key: string | null;
}

function keptListCounts(): KeptListCounts {
  return { nonEmpty: 0, entries: 0, readsByKept: 0, readsByStatement: 0, neverReadByStatement: 0 };
}

function bySource(): BySource {
  return { prepared: 0, instance: 0, node: 0, inline: 0, unrecorded: 0 };
}

function emptyCounts(): EngineCounts {
  return {
    compiles: bySource(),
    routes: Object.fromEntries(IN_MEMORY_ROUTES.map((route) => [route, bySource()])) as Record<
      InMemoryRoute,
      BySource
    >,
    compositions: { first: bySource(), again: bySource() },
    plannings: {
      bySource: bySource(),
      total: 0,
      refused: 0,
      repeatedKey: 0,
      differences: {
        none: 0,
        valueTypes: 0,
        presence: 0,
        schemas: 0,
        schemasAfterReset: 0,
        schemasNewObject: 0,
        schemasOtherFields: 0,
        settings: 0,
      },
      schemaChanges: [],
      schemaResets: 0,
      distinctKeys: 0,
      engines: 0,
    },
    prints: { bySource: bySource(), neverToDatabase: 0 },
    databaseRequests: bySource(),
    tablesWalks: 0,
    fragmentPrograms: { found: 0, planned: 0 },
    keptPlans: { plannings: 0, planningUses: 0, cachedPlans: 0, cachedPlanHits: 0 },
    keptFragments: { composed: 0, placeholders: keptListCounts(), readTables: keptListCounts() },
    runBuilt: [],
    rollups: { demands: 0, matches: 0, offers: 0, inlinePlans: 0, definitionKeys: 0 },
  };
}

/**
 * Counts the work of in-memory statements: compiles, compositions, prints,
 * table walks, routes of `tryInMemoryQuery`, plannings and fragment program
 * reads, each by the source of the compiled statement. A node accounting
 * recorder holds one ({@link NodeAccounting.engine}); a benchmark reads the
 * counts of a phase with {@link take}.
 *
 * While accounting is on, the recorder keeps, per engine and statement key,
 * the signature of the last planning: the type and presence of each value
 * read, the schema objects of the input tables and the settings object. The
 * signatures, the source of each compiled statement and the state of each
 * plan are held by weak keys, so they go with the engine, the compile or the
 * plan; the recorder itself is dropped when accounting is turned off.
 */
export class EngineAccounting {
  #counts = emptyCounts();
  /** The source of each compiled statement, by the compiled statement object. */
  readonly #compiles = new WeakMap<object, StatementSource>();
  /** The state of each plan, by the plan's statement object. */
  readonly #plans = new WeakMap<object, PlanState>();
  /** The plans printed in the current phase. */
  readonly #printed = new Set<PlanState>();
  /** The signature of the last planning of each statement key, by engine. */
  readonly #signatures = new WeakMap<object, Map<string, Signature>>();
  /**
   * Whether each planning's untyped plan (the result of `planStatementAST`)
   * is retained per engine and statement key, with its settings object and
   * value signature, replacing the plan of the key's previous planning. The
   * switch exists to measure the heap that an engine would hold if it kept
   * the untyped plan of each statement key; it changes no result.
   */
  retainPlans = false;
  /**
   * Called with the statement key, the statement and the untyped plan of
   * each planning, or `null`. A benchmark sets it to record what makes the
   * statement keys of its workflows differ (`fleet/statement_keys.ts`).
   */
  statementObserver:
    ((key: string, statement: StatementAST, planned: StatementPlan) => void) | null = null;
  /** The plans that {@link retainPlans} retained, by engine and statement key. */
  readonly #retained = new Map<
    object,
    Map<string, { planned: StatementPlan; settings: unknown; valueTypes: string }>
  >();
  #distinctKeys = 0;
  #schemaResets = 0;
  /** The field changes of the current phase, by their text. */
  readonly #schemaChanges = new Map<string, number>();
  #engines = 0;
  /** The plan whose execution the engine runs on the calling thread now, or `null`. */
  #executing: PlanState | null = null;
  /** The value reads of the current planning, as text. */
  #valueTypes = '';
  #presence = '';
  /** The run-built statements that ran in memory in the current phase, by statement key. */
  readonly #runBuilt = new Map<
    string,
    { source: StatementSource; executions: number; sql: () => string }
  >();
  /** Set while {@link take} prints the SQL of the listed statements, so the prints are not counted. */
  #describing = false;
  /**
   * The kept fragments with a non-empty list that no statement composition
   * has read yet, by fragment, with the kinds of list still unread. Held
   * while accounting is on, and dropped with the recorder.
   */
  readonly #unreadLists = new Map<object, { placeholders: boolean; readTables: boolean }>();

  /** Records that a statement compiled to `compiled` from `source`. */
  recordCompile(compiled: object, source: Exclude<StatementSource, 'unrecorded'>): void {
    this.#compiles.set(compiled, source);
    this.#counts.compiles[source]++;
  }

  /** Records a plan `planned` of the compiled statement `compiled`. */
  recordPlan(planned: object, compiled: object): void {
    this.#plans.set(planned, {
      source: this.#compiles.get(compiled) ?? 'unrecorded',
      composed: false,
      printed: false,
      database: false,
      key: null,
    });
  }

  /** Records a composition of the statement AST of `planned`. */
  recordComposition(planned: object): void {
    const state = this.#state(planned);
    this.#counts.compositions[state.composed ? 'again' : 'first'][state.source]++;
    state.composed = true;
  }

  /** Records a print of the SQL text of `planned`. */
  recordPrint(planned: object): void {
    if (this.#describing) {
      return;
    }
    const state = this.#state(planned);
    this.#counts.prints.bySource[state.source]++;
    state.printed = true;
    this.#printed.add(state);
  }

  /** Records one step of rollup routing. */
  recordRollupWork(work: RollupWork): void {
    this.#counts.rollups[work]++;
  }

  /** Records a walk of a query node for its tables. */
  recordTablesWalk(): void {
    this.#counts.tablesWalks++;
  }

  /** Records a database request of `planned`. */
  recordDatabaseRequest(planned: object): void {
    const state = this.#state(planned);
    this.#counts.databaseRequests[state.source]++;
    state.database = true;
  }

  /**
   * Records that `tryInMemoryQuery` routed `planned` to `route`. `sql` reads
   * the plan's SQL text for an accepted execution of a statement that was
   * not prepared.
   */
  recordRoute(planned: object, route: InMemoryRoute, sql: (() => string) | null): void {
    const state = this.#state(planned);
    this.#counts.routes[route][state.source]++;
    if (route !== 'accepted' || state.source === 'prepared' || sql === null) {
      return;
    }
    const id = `${state.source}\0${state.key ?? ''}`;
    const entry = this.#runBuilt.get(id);
    if (entry === undefined) {
      this.#runBuilt.set(id, { source: state.source, executions: 1, sql });
    } else {
      entry.executions++;
    }
  }

  /** Marks `planned` as the plan whose execution runs now, or none (`null`). */
  executing(planned: object | null): void {
    this.#executing = planned === null ? null : this.#state(planned);
  }

  /** Starts the value reads of a planning. */
  beginPlanning(): void {
    this.#valueTypes = '';
    this.#presence = '';
  }

  /** Records the type of the value at `position` that the planning read. */
  recordValueType(position: number, type: InMemoryValueType | string): void {
    this.#valueTypes += `${position}=${typeof type === 'string' ? type : JSON.stringify(type)};`;
  }

  /** Records whether the value at `position` that the planning read is present. */
  recordValuePresence(position: number, present: boolean): void {
    this.#presence += `${position}=${present ? 1 : 0};`;
  }

  /**
   * Records a planning by `engine` of `statement`, whose key is the hash of its root, with
   * the `settings` object and the schema objects of its input tables
   * (`schemas`), which is empty for a refused planning.
   */
  recordPlanning(
    engine: object,
    statement: StatementAST,
    planned: StatementPlan,
    settings: unknown,
    inputs: readonly (readonly [string, InMemorySchema])[],
    refused: boolean,
  ): void {
    const key = statement.root.hash;
    this.statementObserver?.(key, statement, planned);
    const plannings = this.#counts.plannings;
    const executing = this.#executing;
    plannings.total++;
    plannings.bySource[executing?.source ?? 'unrecorded']++;
    if (executing !== null) {
      executing.key = key;
    }
    if (refused) {
      plannings.refused++;
    }
    let keys = this.#signatures.get(engine);
    if (keys === undefined) {
      keys = new Map();
      this.#signatures.set(engine, keys);
      this.#engines++;
    }
    const schemas = inputs.map(([, schema]) => schema);
    const signature: Signature = {
      valueTypes: this.#valueTypes,
      presence: this.#presence,
      schemas,
      fields: inputs.map(([name, schema]) => [name, schemaFields(schema)]),
      resets: this.#schemaResets,
      settings,
    };
    if (this.retainPlans) {
      let retained = this.#retained.get(engine);
      if (retained === undefined) {
        retained = new Map();
        this.#retained.set(engine, retained);
      }
      retained.set(key, { planned, settings, valueTypes: signature.valueTypes });
    }
    const previous = keys.get(key);
    keys.set(key, signature);
    if (previous === undefined) {
      this.#distinctKeys++;
      return;
    }
    plannings.repeatedKey++;
    const differences = plannings.differences;
    const types = previous.valueTypes !== signature.valueTypes;
    const presence = previous.presence !== signature.presence;
    const tables =
      previous.schemas.length !== schemas.length ||
      previous.schemas.some((schema, index) => schema !== schemas[index]);
    const options = previous.settings !== settings;
    differences.valueTypes += types ? 1 : 0;
    differences.presence += presence ? 1 : 0;
    if (tables) {
      differences.schemas++;
      const change = fieldChanges(previous.fields, signature.fields);
      if (change !== '') {
        differences.schemasOtherFields++;
        this.#schemaChanges.set(change, (this.#schemaChanges.get(change) ?? 0) + 1);
      } else if (previous.resets !== signature.resets) {
        differences.schemasAfterReset++;
      } else {
        differences.schemasNewObject++;
      }
    }
    differences.settings += options ? 1 : 0;
    if (!types && !presence && !tables && !options) {
      differences.none++;
    }
  }

  /**
   * The plans that {@link retainPlans} retained: their number, the plans
   * that use the program of a kept fragment, and the plans that hold an AST
   * region or a fragment anywhere in their objects.
   */
  retainedPlans(): { plans: number; usingKeptPrograms: number; holdingRegions: number } {
    let plans = 0;
    let usingKeptPrograms = 0;
    let holdingRegions = 0;
    for (const retained of this.#retained.values()) {
      for (const { planned } of retained.values()) {
        plans++;
        if ('statement' in planned && planned.statement.fragments.some((program) => program.kept)) {
          usingKeptPrograms++;
        }
        if (holdsRegion(planned, new Set())) {
          holdingRegions++;
        }
      }
    }
    return { plans, usingKeptPrograms, holdingRegions };
  }

  /** Records that the schema intern table (`inMemorySchemaOf`) was reset. */
  recordSchemaReset(): void {
    this.#schemaResets++;
    this.#counts.plannings.schemaResets++;
  }

  /** Records a read of `FragmentPrograms.kept` that found a kept program (`true`) or planned one. */
  recordFragmentProgram(found: boolean): void {
    this.#counts.fragmentPrograms[found ? 'found' : 'planned']++;
  }

  /** Records a kept planning of a statement that an execution used (`true`), or a planning that was kept. */
  recordKeptPlanning(used: boolean): void {
    const counts = this.#counts.keptPlans;
    if (used) {
      counts.planningUses++;
    } else {
      counts.plannings++;
    }
  }

  /**
   * Records a hit of the plan cache of a kept planning (`true`), or a
   * specialized plan that a kept planning cached.
   */
  recordPlanCache(hit: boolean): void {
    const counts = this.#counts.keptPlans;
    if (hit) {
      counts.cachedPlanHits++;
    } else {
      counts.cachedPlans++;
    }
  }

  /**
   * Records that a composer wrote the kept fragment `fragment`, whose lists
   * of free placeholders and of read tables hold `placeholders` and
   * `readTables` entries.
   */
  recordKeptFragment(fragment: object, placeholders: number, readTables: number): void {
    const counts = this.#counts.keptFragments;
    counts.composed++;
    if (placeholders > 0) {
      counts.placeholders.nonEmpty++;
      counts.placeholders.entries += placeholders;
    }
    if (readTables > 0) {
      counts.readTables.nonEmpty++;
      counts.readTables.entries += readTables;
    }
    if (placeholders > 0 || readTables > 0) {
      this.#unreadLists.set(fragment, {
        placeholders: placeholders > 0,
        readTables: readTables > 0,
      });
    }
  }

  /**
   * Records that a composition read the lists of the kept fragment
   * `fragment`, which hold `placeholders` and `readTables` entries: a
   * composition that writes a kept fragment (`byKept`), or the composition
   * of a statement.
   */
  recordKeptListRead(
    fragment: object,
    placeholders: number,
    readTables: number,
    byKept: boolean,
  ): void {
    const counts = this.#counts.keptFragments;
    const field = byKept ? 'readsByKept' : 'readsByStatement';
    if (placeholders > 0) {
      counts.placeholders[field]++;
    }
    if (readTables > 0) {
      counts.readTables[field]++;
    }
    if (byKept) {
      return;
    }
    const unread = this.#unreadLists.get(fragment);
    if (unread === undefined) {
      return;
    }
    unread.placeholders &&= placeholders === 0;
    unread.readTables &&= readTables === 0;
    if (!unread.placeholders && !unread.readTables) {
      this.#unreadLists.delete(fragment);
    }
  }

  /** The counts since the last call; starts the next phase. */
  take(): EngineCounts {
    const counts = this.#counts;
    this.#counts = emptyCounts();
    counts.plannings.distinctKeys = this.#distinctKeys;
    counts.plannings.engines = this.#engines;
    counts.plannings.schemaChanges = [...this.#schemaChanges]
      .map(([change, plannings]) => ({ change, plannings }))
      .sort((a, b) => b.plannings - a.plannings)
      .slice(0, LISTED_STATEMENTS);
    this.#schemaChanges.clear();
    for (const state of this.#printed) {
      if (!state.database) {
        counts.prints.neverToDatabase++;
      }
    }
    this.#printed.clear();
    for (const unread of this.#unreadLists.values()) {
      counts.keptFragments.placeholders.neverReadByStatement += unread.placeholders ? 1 : 0;
      counts.keptFragments.readTables.neverReadByStatement += unread.readTables ? 1 : 0;
    }
    this.#describing = true;
    try {
      counts.runBuilt = [...this.#runBuilt.values()]
        .sort((a, b) => b.executions - a.executions)
        .slice(0, LISTED_STATEMENTS)
        .map(({ source, executions, sql }) => ({
          source,
          executions,
          sql: sql().replace(/\s+/g, ' ').slice(0, SQL_PREFIX),
        }));
    } finally {
      this.#describing = false;
    }
    this.#runBuilt.clear();
    return counts;
  }

  #state(planned: object): PlanState {
    let state = this.#plans.get(planned);
    if (state === undefined) {
      state = { source: 'unrecorded', composed: false, printed: false, database: false, key: null };
      this.#plans.set(planned, state);
    }
    return state;
  }
}

/** Each column of `schema` as `name:type`, with ` unorderable` for a column that cannot be ordered. */
function schemaFields(schema: InMemorySchema): string[] {
  return [...schema.columns].map((name) => {
    const type = schema.scalar_types.get(name);
    const described =
      type === undefined ? `opaque ${schema.opaque_type_ids?.get(name)}` : JSON.stringify(type);
    return `${name}:${described}${schema.unorderable.has(name) ? ' unorderable' : ''}`;
  });
}

/** The changed inputs and fields between two plannings, as text; empty when the fields are equal. */
function fieldChanges(before: Signature['fields'], after: Signature['fields']): string {
  const changes: string[] = [];
  const length = Math.max(before.length, after.length);
  for (let index = 0; index < length; index++) {
    const [name, fields] = after[index] ?? ['(none)', []];
    const [previousName, previousFields] = before[index] ?? ['(none)', []];
    if (name !== previousName) {
      changes.push(`input ${previousName} → ${name}`);
      continue;
    }
    const removed = previousFields.filter((field) => !fields.includes(field));
    const added = fields.filter((field) => !previousFields.includes(field));
    if (removed.length > 0 || added.length > 0) {
      changes.push(`${name}: -[${removed.join(', ')}] +[${added.join(', ')}]`);
    } else if (previousFields.join() !== fields.join()) {
      changes.push(`${name}: column order`);
    }
  }
  return changes.join('; ').slice(0, SQL_PREFIX);
}

/** Whether `value` holds an AST region or a fragment anywhere in its objects. */
function holdsRegion(value: unknown, seen: Set<object>): boolean {
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return false;
  }
  seen.add(value);
  if (value instanceof ASTRegion || value instanceof ASTFragment) {
    return true;
  }
  const entries =
    value instanceof Map ? [...value.keys(), ...value.values()] : Object.values(value);
  return entries.some((entry) => holdsRegion(entry, seen));
}

/** The counts of `counts` summed. */
export function sumEngineCounts(counts: readonly EngineCounts[]): EngineCounts {
  const total = emptyCounts();
  const add = (target: BySource, source: BySource) => {
    for (const key of STATEMENT_SOURCES) {
      target[key] += source[key];
    }
  };
  for (const entry of counts) {
    add(total.compiles, entry.compiles);
    for (const route of IN_MEMORY_ROUTES) {
      add(total.routes[route], entry.routes[route]);
    }
    add(total.compositions.first, entry.compositions.first);
    add(total.compositions.again, entry.compositions.again);
    const plannings = total.plannings;
    add(plannings.bySource, entry.plannings.bySource);
    plannings.total += entry.plannings.total;
    plannings.refused += entry.plannings.refused;
    plannings.schemaResets += entry.plannings.schemaResets;
    for (const { change, plannings: count } of entry.plannings.schemaChanges) {
      const known = plannings.schemaChanges.find((row) => row.change === change);
      if (known === undefined) {
        plannings.schemaChanges.push({ change, plannings: count });
      } else {
        known.plannings += count;
      }
    }
    plannings.repeatedKey += entry.plannings.repeatedKey;
    for (const key of Object.keys(plannings.differences) as (keyof PlanningDifferences)[]) {
      plannings.differences[key] += entry.plannings.differences[key];
    }
    plannings.distinctKeys = Math.max(plannings.distinctKeys, entry.plannings.distinctKeys);
    plannings.engines = Math.max(plannings.engines, entry.plannings.engines);
    add(total.prints.bySource, entry.prints.bySource);
    total.prints.neverToDatabase += entry.prints.neverToDatabase;
    add(total.databaseRequests, entry.databaseRequests);
    total.tablesWalks += entry.tablesWalks;
    total.fragmentPrograms.found += entry.fragmentPrograms.found;
    total.fragmentPrograms.planned += entry.fragmentPrograms.planned;
    for (const key of Object.keys(total.keptPlans) as (keyof EngineCounts['keptPlans'])[]) {
      total.keptPlans[key] += entry.keptPlans[key];
    }
    total.keptFragments.composed += entry.keptFragments.composed;
    for (const key of Object.keys(total.rollups) as RollupWork[]) {
      total.rollups[key] += entry.rollups[key];
    }
    for (const kind of ['placeholders', 'readTables'] as const) {
      const target = total.keptFragments[kind];
      const source = entry.keptFragments[kind];
      target.nonEmpty += source.nonEmpty;
      target.entries += source.entries;
      target.readsByKept += source.readsByKept;
      target.readsByStatement += source.readsByStatement;
      // A state at the end of a phase, not a count of the phase.
      target.neverReadByStatement = Math.max(
        target.neverReadByStatement,
        source.neverReadByStatement,
      );
    }
  }
  const runBuilt = new Map<string, RunBuiltStatement>();
  for (const entry of counts) {
    for (const statement of entry.runBuilt) {
      const id = `${statement.source}\0${statement.sql}`;
      const known = runBuilt.get(id);
      if (known === undefined) {
        runBuilt.set(id, { ...statement });
      } else {
        known.executions += statement.executions;
      }
    }
  }
  total.runBuilt = [...runBuilt.values()].sort((a, b) => b.executions - a.executions);
  return total;
}

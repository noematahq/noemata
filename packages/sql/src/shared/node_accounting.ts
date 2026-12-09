import { EngineAccounting } from './engine/engine_accounting.ts';
import type { QueryNodeBase } from './query_node_base.ts';
import type { QuerySyntax, QuerySyntaxPosition } from './query_syntax.ts';

/**
 * How a query node was constructed: `cached` when {@link QueryNodeBase.intern}
 * stored it by its exact key, `text` when `internByText` stored it by its text
 * key, `adopted` when a `QuerySyntax` keeps it as its leaf, `bypass`
 * when `intern` built it uncached because its body holds an uncached node or a
 * value without a key, and `uncached` otherwise.
 */
export type NodeConstructionPath = 'cached' | 'text' | 'adopted' | 'bypass' | 'uncached';

/** The grammar position of a parsed text. */
export type ParsePosition = QuerySyntaxPosition;

/** Constructions of one node kind on one path, at one site or in total. */
export interface NodeConstructionCount {
  kind: string;
  path: NodeConstructionPath;
  constructions: number;
  /** Distinct exact keys among the constructions. */
  distinct: number;
  /** Constructions whose exact key an earlier construction in the process had. */
  repeats: number;
  /** Constructions of nodes without an exact key. */
  unkeyed: number;
}

/** Constructions at one site: the first stack frame outside `packages/sql/src/shared/`. */
export interface NodeSiteCount extends NodeConstructionCount {
  /** `path:line`, with the path relative to the repository root. */
  site: string;
}

/** Parses of texts in one position. */
export interface ParseCount {
  position: ParsePosition;
  parses: number;
  /** Parses of a text that an earlier parse in the same position had. */
  repeats: number;
}

/**
 * Counts parses requested at one site, identified by the first stack frame
 * outside the ClickHouse SQL and SQL shared source directories.
 */
export interface ParseSiteCount extends ParseCount {
  /** `path:line`, with the path relative to the repository root. */
  site: string;
  /** The frame that called the parser or a syntax tree fact, as `path:line`. */
  caller: string;
  /** Distinct texts among the parses at the site. */
  distinct: number;
}

/**
 * Calls of one method on nodes of one class, at one site or in total. For a
 * fact, the method is the fact's name.
 */
export interface NodeMethodCount {
  /** The name of the receiving node's constructor. */
  className: string;
  method: string;
  calls: number;
  /** Distinct receiving nodes, by identity. */
  distinct: number;
  /** Calls on a node that received an earlier call: `calls` minus `distinct`. */
  repeats: number;
  /** Calls that ran the method body instead of returning a result the node kept. */
  computed: number;
}

/** Method calls at one site: the first stack frame outside `packages/sql/src/shared/`. */
export interface NodeMethodSiteCount extends NodeMethodCount {
  /** `path:line`, with the path relative to the repository root. */
  site: string;
}

/**
 * Where a node cache lookup happened: `intern` and `text` for the cached
 * builders, `probe` for the uncached ones, and `syntax` for the interned
 * syntax of a position and text.
 */
export type NodeLookupSource = 'intern' | 'text' | 'probe' | 'syntax';

/** A node or syntax that a node cache holds. */
export type InternedNode = QueryNodeBase<string, unknown> | QuerySyntax;

/** The part of a node cache that a recorder reads. */
export interface NodeLookupCache {
  /** Retained entries. */
  readonly size: number;
}

/**
 * The outcome of a node cache lookup: `bypass` for a body that holds an
 * uncached node or a value without a key, which is not looked up.
 */
export type NodeLookupOutcome = 'hit' | 'miss' | 'bypass';

/** Node cache lookups of one source and outcome. */
export interface NodeLookupCount {
  source: NodeLookupSource;
  outcome: NodeLookupOutcome;
  lookups: number;
}

/** The traversals of one pass and the nodes they visited. */
export interface TraversalCount {
  /** The pass's name, or the call site of a driver that has no name for its pass. */
  pass: string;
  traversals: number;
  visited: number;
}

/** The rewrites of one pass and how many of them returned their input unchanged. */
export interface RewriteCount {
  /** The pass's name, or the call site of a driver that has no name for its pass. */
  pass: string;
  rewrites: number;
  unchanged: number;
}

/** What a {@link NodeAccounting} recorded, each list sorted by its count, descending. */
export interface NodeAccountingReport {
  /** Query node constructions; `distinct` counts the exact keys across every kind and path. */
  summary: Omit<NodeConstructionCount, 'kind' | 'path'>;
  totals: NodeConstructionCount[];
  sites: NodeSiteCount[];
  ast: { kind: string; constructions: number }[];
  parses: ParseCount[];
  parseSites: ParseSiteCount[];
  /** Object trees that a dialect decoded from the fragment a syntax keeps, by position. */
  decodes: { position: ParsePosition; decodes: number }[];
  methods: NodeMethodCount[];
  methodSites: NodeMethodSiteCount[];
  lookups: NodeLookupCount[];
  traversals: TraversalCount[];
  rewrites: RewriteCount[];
}

/** A construction whose exact key is computed after the constructor returns. */
interface PendingNode {
  path: NodeConstructionPath;
  site: string;
}

/** Constructions of one kind on one path, at one site or in total. */
interface Tally {
  kind: string;
  path: NodeConstructionPath;
  site: string;
  constructions: number;
  keys: Set<string>;
  repeats: number;
  unkeyed: number;
}

/** Calls of one method on one class, at one site or in total. */
interface MethodTally {
  className: string;
  method: string;
  site: string;
  calls: number;
  /** The receiving nodes. */
  nodes: Set<QueryNodeBase<string, unknown>>;
  computed: number;
}

/** Stack frames captured per construction; enough to pass the builders, caches, and templates. */
const STACK_TRACE_LIMIT = 64;

/** The repository root, as a `file:` URL and as a path. */
const ROOT_URL = new URL('../../../../', import.meta.url).href;
const ROOT_PATH = decodeURIComponent(new URL(ROOT_URL).pathname);
/** The directory of this module relative to the repository root: `packages/sql/src/shared/`. */
export const SHARED_DIRECTORY = relativeToRoot(new URL('./', import.meta.url).href);
/** The directories whose frames a parse site skips: the parser and the query node packages. */
const PARSER_DIRECTORIES = ['packages/clickhouse-sql/src/shared/', SHARED_DIRECTORY];
/** This module and the modules that define the parser functions and the syntax tree facts. */
const PARSER_MODULES: ReadonlySet<string> = new Set([
  relativeToRoot(import.meta.url),
  'packages/clickhouse-sql/src/shared/parser.ts',
  'packages/clickhouse-sql/src/shared/syntax_trees.ts',
]);

/** The location at the end of a V8 stack line: `at fn (location:line:column)` or `at location:line:column`. */
const FRAME = /(?:\(|at )([^()\s][^()]*):(\d+):\d+\)?$/;

/**
 * Records query node constructions, ClickHouse AST node constructions,
 * parses, and node method calls while {@link enableNodeAccounting} is
 * enabled. A node's exact key is computed after its constructor and cache
 * have finished with it, either in a microtask or when the report is read.
 */
export class NodeAccounting {
  /**
   * The counts of in-memory statement work, or `null` when this recorder
   * does not count it. The sites call `nodeAccounting?.engine?.record…`.
   */
  readonly engine: EngineAccounting | null = null;
  readonly #pending = new Map<QueryNodeBase<string, unknown>, PendingNode>();
  #flushQueued = false;
  readonly #keys = new Set<string>();
  readonly #totals = new Map<string, Tally>();
  readonly #sites = new Map<string, Tally>();
  readonly #ast = new Map<string, number>();
  readonly #parses = new Map<ParsePosition, { count: ParseCount; texts: Set<string> }>();
  readonly #decodes = new Map<ParsePosition, number>();
  readonly #parseSites = new Map<
    string,
    { count: Omit<ParseSiteCount, 'distinct'>; texts: Set<string> }
  >();
  readonly #methodSites = new Map<string, MethodTally>();
  readonly #lookups = new Map<string, NodeLookupCount>();
  readonly #traversals = new Map<string, TraversalCount>();
  readonly #rewrites = new Map<string, RewriteCount>();

  /**
   * Records a node construction from the `QueryNodeBase` constructor. For an
   * object node, records the frame that called its class constructor, including
   * when the class is defined outside this package.
   */
  recordNode(node: QueryNodeBase<string, unknown>): void {
    const { site } = stackSite(
      [SHARED_DIRECTORY],
      false,
      node.isObjectNode ? node.constructor : stackSite,
    );
    this.#pending.set(node, { path: 'uncached', site });
    if (!this.#flushQueued) {
      this.#flushQueued = true;
      queueMicrotask(() => {
        this.#flushQueued = false;
        this.#flush();
      });
    }
  }

  /** Sets the path of a node constructed since the last flush. */
  recordPath(node: QueryNodeBase<string, unknown>, path: NodeConstructionPath): void {
    const pending = this.#pending.get(node);
    if (pending !== undefined) {
      pending.path = path;
    }
  }

  /** Records the construction of a ClickHouse AST node of `kind`. */
  recordAstNode(kind: string): void {
    this.#ast.set(kind, (this.#ast.get(kind) ?? 0) + 1);
  }

  /** Records that a dialect decoded an object tree from the fragment that a syntax in `position` keeps. */
  recordDecode(position: ParsePosition): void {
    this.#decodes.set(position, (this.#decodes.get(position) ?? 0) + 1);
  }

  /** Records a parse of `text` in `position`, with the site that requested it. */
  recordParse(position: ParsePosition, text: string): void {
    let entry = this.#parses.get(position);
    if (entry === undefined) {
      entry = { count: { position, parses: 0, repeats: 0 }, texts: new Set() };
      this.#parses.set(position, entry);
    }
    const { count, texts } = entry;
    count.parses++;
    const repeat = texts.has(text);
    if (repeat) {
      count.repeats++;
    } else {
      texts.add(text);
    }
    const { site, caller } = stackSite(PARSER_DIRECTORIES, true);
    const id = `${site}\0${caller}\0${position}`;
    let siteEntry = this.#parseSites.get(id);
    if (siteEntry === undefined) {
      siteEntry = {
        count: { site, caller, position, parses: 0, repeats: 0 },
        texts: new Set(),
      };
      this.#parseSites.set(id, siteEntry);
    }
    siteEntry.count.parses++;
    siteEntry.texts.add(text);
    if (repeat) {
      siteEntry.count.repeats++;
    }
  }

  /**
   * Records a call of `method` on `node`, with the call site. `kept` is
   * `true` when the call returned a result that the node kept.
   */
  recordCall(node: QueryNodeBase<string, unknown>, method: string, kept: boolean): void {
    const className = node.constructor.name;
    const { site } = stackSite([SHARED_DIRECTORY], false);
    const entry = methodTally(this.#methodSites, className, method, site);
    entry.calls++;
    entry.nodes.add(node);
    if (!kept) {
      entry.computed++;
    }
  }

  /**
   * Records a template slot substitution as a call of `method` on
   * `QueryTemplate`: `compose` while a builder flattens a child template,
   * `substituteSlots` when a reader builds a bound tree. The site is the
   * reader that asked for it: the first frame outside the node modules,
   * followed by the first frame outside `packages/sql/src/shared/` when the
   * two differ.
   */
  recordSubstitution(method: 'compose' | 'substituteSlots' | 'builtRoot'): void {
    const reader = readerSite();
    const { site } = stackSite([SHARED_DIRECTORY], false);
    const entry = methodTally(
      this.#methodSites,
      'QueryTemplate',
      method,
      reader === site ? site : `${reader} < ${site}`,
    );
    entry.calls++;
    entry.computed++;
  }

  /**
   * Records a node cache lookup of `source` with `outcome`. `_node` is the
   * node a hit returned or a miss stored in `_cache`. A bypass has no node;
   * a probe miss may include its cache but has no node. This recorder counts
   * the lookup only.
   */
  recordLookup(
    source: NodeLookupSource,
    outcome: NodeLookupOutcome,
    _node?: InternedNode,
    _cache?: NodeLookupCache,
  ): void {
    const id = `${source}\0${outcome}`;
    let entry = this.#lookups.get(id);
    if (entry === undefined) {
      entry = { source, outcome, lookups: 0 };
      this.#lookups.set(id, entry);
    }
    entry.lookups++;
  }

  /**
   * Records that the instance statement whose query is `_invocation`
   * replaced its prepared form `_replaced` (`null` before its first) with
   * `_prepared`. This recorder records nothing; a benchmark recorder counts
   * the replacements.
   */
  recordPrepared(
    _invocation: QueryNodeBase<string, unknown>,
    _replaced: object | null,
    _prepared: object,
  ): void {
    // Only a subclass counts prepared statements.
  }

  /**
   * Records one traversal of `pass` that visited `visited` nodes. A `null`
   * pass is named by the first stack frame outside the traversal drivers.
   */
  recordTraversal(pass: string | null, visited: number): void {
    const name = pass ?? driverSite();
    let entry = this.#traversals.get(name);
    if (entry === undefined) {
      entry = { pass: name, traversals: 0, visited: 0 };
      this.#traversals.set(name, entry);
    }
    entry.traversals++;
    entry.visited += visited;
  }

  /**
   * Records one rewrite of `pass`; `unchanged` is `true` when the rewrite
   * returned its input. A `null` pass is named as in {@link recordTraversal}.
   */
  recordRewrite(pass: string | null, unchanged: boolean): void {
    const name = pass ?? driverSite();
    let entry = this.#rewrites.get(name);
    if (entry === undefined) {
      entry = { pass: name, rewrites: 0, unchanged: 0 };
      this.#rewrites.set(name, entry);
    }
    entry.rewrites++;
    if (unchanged) {
      entry.unchanged++;
    }
  }

  /** The node cache lookups, traversals, and rewrites recorded so far. */
  passCounts(): Pick<NodeAccountingReport, 'lookups' | 'traversals' | 'rewrites'> {
    return {
      lookups: [...this.#lookups.values()]
        .map((entry) => ({ ...entry }))
        .sort(
          (a, b) =>
            b.lookups - a.lookups || compare(a.source, b.source) || compare(a.outcome, b.outcome),
        ),
      traversals: [...this.#traversals.values()]
        .map((entry) => ({ ...entry }))
        .sort((a, b) => b.visited - a.visited || compare(a.pass, b.pass)),
      rewrites: [...this.#rewrites.values()]
        .map((entry) => ({ ...entry }))
        .sort((a, b) => b.rewrites - a.rewrites || compare(a.pass, b.pass)),
    };
  }

  /** The counts recorded so far. */
  report(): NodeAccountingReport {
    this.#flush();
    const totals = [...this.#totals.values()].map(counts).sort(byConstructions);
    const sum = (key: 'constructions' | 'repeats' | 'unkeyed') =>
      totals.reduce((total, row) => total + row[key], 0);
    return {
      summary: {
        constructions: sum('constructions'),
        distinct: this.#keys.size,
        repeats: sum('repeats'),
        unkeyed: sum('unkeyed'),
      },
      totals,
      sites: [...this.#sites.values()]
        .map((entry) => ({ site: entry.site, ...counts(entry) }))
        .sort(byConstructions),
      ast: [...this.#ast]
        .map(([kind, constructions]) => ({ kind, constructions }))
        .sort((a, b) => b.constructions - a.constructions || compare(a.kind, b.kind)),
      parses: [...this.#parses.values()]
        .map(({ count }) => ({ ...count }))
        .sort((a, b) => b.parses - a.parses || compare(a.position, b.position)),
      parseSites: [...this.#parseSites.values()]
        .map(({ count, texts }) => ({ ...count, distinct: texts.size }))
        .sort(
          (a, b) =>
            b.parses - a.parses ||
            compare(a.site, b.site) ||
            compare(a.caller, b.caller) ||
            compare(a.position, b.position),
        ),
      decodes: [...this.#decodes]
        .map(([position, decodes]) => ({ position, decodes }))
        .sort((a, b) => b.decodes - a.decodes || compare(a.position, b.position)),
      methods: methodTotals(this.#methodSites.values()).map(methodCounts).sort(byCalls),
      methodSites: [...this.#methodSites.values()]
        .map((entry) => ({ site: entry.site, ...methodCounts(entry) }))
        .sort(byCalls),
      ...this.passCounts(),
    };
  }

  /**
   * Computes the exact keys of the pending nodes in construction order. The
   * iteration also visits nodes constructed while it computes a key.
   */
  #flush(): void {
    for (const [node, { path, site }] of this.#pending) {
      const key = accountingKey(node);
      const repeat = key !== undefined && this.#keys.has(key);
      if (key !== undefined) {
        this.#keys.add(key);
      }
      tally(this.#totals, node.kind, path, '', key, repeat);
      tally(this.#sites, node.kind, path, site, key, repeat);
    }
    this.#pending.clear();
  }
}

/** What a {@link NodeCounts} recorded. */
export interface NodeCountsReport extends Pick<
  NodeAccountingReport,
  'lookups' | 'traversals' | 'rewrites'
> {
  /** Query node constructions by kind and path, without exact keys or sites. */
  constructions: { kind: string; path: NodeConstructionPath; constructions: number }[];
}

/**
 * A recorder of construction counts, node cache lookups, traversals,
 * rewrites, and the work of in-memory statements ({@link EngineAccounting}).
 * It captures no stack for a construction, so a benchmark can run with it
 * enabled.
 */
export class NodeCounts extends NodeAccounting {
  override readonly engine = new EngineAccounting();
  /** Constructions by kind and path. */
  readonly #constructions = new Map<string, number>();
  /** The last constructed node, which is counted once the next construction or {@link counts} settles its path. */
  #last: QueryNodeBase<string, unknown> | null = null;
  #lastPath: NodeConstructionPath = 'uncached';

  override recordNode(node: QueryNodeBase<string, unknown>): void {
    this.#settle();
    this.#last = node;
    this.#lastPath = 'uncached';
  }

  override recordPath(node: QueryNodeBase<string, unknown>, path: NodeConstructionPath): void {
    if (node === this.#last) {
      this.#lastPath = path;
    }
  }

  override recordAstNode(): void {
    // Only counts are recorded.
  }

  override recordParse(): void {
    // Only counts are recorded.
  }

  override recordDecode(): void {
    // Only counts are recorded.
  }

  override recordCall(
    _node: QueryNodeBase<string, unknown>,
    _method: string,
    _kept: boolean,
  ): void {
    // Only counts are recorded. A subclass reads the arguments.
  }

  override recordSubstitution(): void {
    // Only counts are recorded.
  }

  /** The counts recorded so far. */
  counts(): NodeCountsReport {
    this.#settle();
    return {
      constructions: [...this.#constructions]
        .map(([id, constructions]) => {
          const [kind, path] = id.split('\0') as [string, NodeConstructionPath];
          return { kind, path, constructions };
        })
        .sort(
          (a, b) =>
            b.constructions - a.constructions || compare(a.kind, b.kind) || compare(a.path, b.path),
        ),
      ...this.passCounts(),
    };
  }

  /** Adds the last constructed node to the counts. */
  #settle(): void {
    const last = this.#last;
    if (last === null) {
      return;
    }
    const id = `${last.kind}\0${this.#lastPath}`;
    this.#constructions.set(id, (this.#constructions.get(id) ?? 0) + 1);
    this.#last = null;
  }
}

/**
 * The recorder that construction sites report to, or `null` while
 * accounting is off. Each construction site checks it once.
 */
export let nodeAccounting: NodeAccounting | null = null;

/** `Error.stackTraceLimit` before {@link enableNodeAccounting} raised it. */
let savedStackTraceLimit = 0;

/**
 * Starts `accounting` as the recorder, a new one by default, and raises
 * `Error.stackTraceLimit` until {@link disableNodeAccounting}. A subclass
 * records less, such as only the nodes constructed.
 */
export function enableNodeAccounting(accounting = new NodeAccounting()): NodeAccounting {
  if (nodeAccounting === null) {
    savedStackTraceLimit = Error.stackTraceLimit;
    Error.stackTraceLimit = Math.max(Error.stackTraceLimit, STACK_TRACE_LIMIT);
  }
  nodeAccounting = accounting;
  return nodeAccounting;
}

/** Stops recording and restores `Error.stackTraceLimit`. */
export function disableNodeAccounting(): void {
  if (nodeAccounting === null) {
    return;
  }
  nodeAccounting = null;
  Error.stackTraceLimit = savedStackTraceLimit;
}

/** `report` as indented JSON. */
export function serializeNodeAccountingReport(report: NodeAccountingReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/** Formats `report` as tables sorted by counts, with at most `maxSites` rows in each site table. */
export function formatNodeAccountingReport(report: NodeAccountingReport, maxSites: number): string {
  const { summary } = report;
  const lines = [
    `Query nodes: ${summary.constructions} constructions, ${summary.distinct} distinct exact keys, ${summary.repeats} repeats, ${summary.unkeyed} unkeyed`,
    '',
    ...table(COUNT_COLUMNS, report.totals.map(countCells)),
    '',
    `Sites (${Math.min(maxSites, report.sites.length)} of ${report.sites.length}):`,
    ...table(
      ['site', ...COUNT_COLUMNS],
      report.sites.slice(0, maxSites).map((row) => [row.site, ...countCells(row)]),
    ),
    '',
    'ClickHouse AST nodes built by the parser:',
    ...table(
      ['kind', 'constructions'],
      report.ast.map((row) => [row.kind, row.constructions]),
    ),
    '',
    'Parses:',
    ...table(
      ['position', 'parses', 'repeats'],
      report.parses.map((row) => [row.position, row.parses, row.repeats]),
    ),
    '',
    `Parse sites (${Math.min(maxSites, report.parseSites.length)} of ${report.parseSites.length}):`,
    ...table(
      ['site', 'caller', 'position', 'parses', 'distinct', 'repeats'],
      report.parseSites
        .slice(0, maxSites)
        .map((row) => [row.site, row.caller, row.position, row.parses, row.distinct, row.repeats]),
    ),
    '',
    'Decoded syntax trees:',
    ...table(
      ['position', 'decodes'],
      report.decodes.map((row) => [row.position, row.decodes]),
    ),
    '',
    'Node cache lookups:',
    ...table(
      ['source', 'outcome', 'lookups'],
      report.lookups.map((row) => [row.source, row.outcome, row.lookups]),
    ),
    '',
    'Traversals:',
    ...table(
      ['pass', 'traversals', 'visited'],
      report.traversals.map((row) => [row.pass, row.traversals, row.visited]),
    ),
    '',
    'Rewrites:',
    ...table(
      ['pass', 'rewrites', 'unchanged'],
      report.rewrites.map((row) => [row.pass, row.rewrites, row.unchanged]),
    ),
    '',
    'Node method calls:',
    ...table(METHOD_HEADER, report.methods.map(methodCells)),
    '',
    `Node method sites (${Math.min(maxSites, report.methodSites.length)} of ${report.methodSites.length}):`,
    ...table(
      ['site', ...METHOD_HEADER],
      report.methodSites.slice(0, maxSites).map((row) => [row.site, ...methodCells(row)]),
    ),
  ];
  return `${lines.join('\n')}\n`;
}

/** The columns of a {@link NodeConstructionCount} row in the text tables. */
const COUNT_COLUMNS = ['kind', 'path', 'constructions', 'distinct', 'repeats', 'unkeyed'] as const;

function countCells(row: NodeConstructionCount): (string | number)[] {
  return COUNT_COLUMNS.map((column) => row[column]);
}

/** The columns of a {@link NodeMethodCount} row in the text tables. */
const METHOD_COLUMNS = ['className', 'method', 'calls', 'distinct', 'repeats', 'computed'] as const;

const METHOD_HEADER = ['class', ...METHOD_COLUMNS.slice(1)];

function methodCells(row: NodeMethodCount): (string | number)[] {
  return METHOD_COLUMNS.map((column) => row[column]);
}

/** Rows padded to their column widths, with numbers aligned right. */
function table(header: readonly string[], rows: (string | number)[][]): string[] {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => String(row[column]).length)),
  );
  const format = (row: readonly (string | number)[]) =>
    row
      .map((cell, column) =>
        typeof cell === 'number'
          ? String(cell).padStart(widths[column]!)
          : cell.padEnd(widths[column]!),
      )
      .join('  ')
      .trimEnd();
  return [format(header), ...rows.map(format)];
}

/** The exact key of `node`, or `undefined` when the node has none. */
function accountingKey(node: QueryNodeBase<string, unknown>): string | undefined {
  try {
    return node.exactKey;
  } catch {
    return undefined;
  }
}

/** Adds one construction to the tally of `kind`, `path`, and `site` in `tallies`. */
function tally(
  tallies: Map<string, Tally>,
  kind: string,
  path: NodeConstructionPath,
  site: string,
  key: string | undefined,
  repeat: boolean,
): void {
  const id = `${site}\0${kind}\0${path}`;
  let entry = tallies.get(id);
  if (entry === undefined) {
    entry = { kind, path, site, constructions: 0, keys: new Set(), repeats: 0, unkeyed: 0 };
    tallies.set(id, entry);
  }
  entry.constructions++;
  if (key === undefined) {
    entry.unkeyed++;
  } else {
    entry.keys.add(key);
  }
  if (repeat) {
    entry.repeats++;
  }
}

/** The tally of `className`, `method`, and `site` in `tallies`, added when missing. */
function methodTally(
  tallies: Map<string, MethodTally>,
  className: string,
  method: string,
  site: string,
): MethodTally {
  const id = `${site}\0${className}\0${method}`;
  let entry = tallies.get(id);
  if (entry === undefined) {
    entry = { className, method, site, calls: 0, nodes: new Set(), computed: 0 };
    tallies.set(id, entry);
  }
  return entry;
}

/** The site tallies summed per class and method, with the union of their receiving nodes. */
function methodTotals(sites: Iterable<MethodTally>): MethodTally[] {
  const totals = new Map<string, MethodTally>();
  for (const entry of sites) {
    const total = methodTally(totals, entry.className, entry.method, '');
    total.calls += entry.calls;
    total.computed += entry.computed;
    for (const node of entry.nodes) {
      total.nodes.add(node);
    }
  }
  return [...totals.values()];
}

function methodCounts(entry: MethodTally): NodeMethodCount {
  return {
    className: entry.className,
    method: entry.method,
    calls: entry.calls,
    distinct: entry.nodes.size,
    repeats: entry.calls - entry.nodes.size,
    computed: entry.computed,
  };
}

function byCalls(
  a: NodeMethodCount & { site?: string },
  b: NodeMethodCount & { site?: string },
): number {
  return (
    b.calls - a.calls ||
    compare(a.site ?? '', b.site ?? '') ||
    compare(a.className, b.className) ||
    compare(a.method, b.method)
  );
}

function counts(entry: Tally): NodeConstructionCount {
  return {
    kind: entry.kind,
    path: entry.path,
    constructions: entry.constructions,
    distinct: entry.keys.size,
    repeats: entry.repeats,
    unkeyed: entry.unkeyed,
  };
}

function byConstructions(
  a: NodeConstructionCount & { site?: string },
  b: NodeConstructionCount & { site?: string },
): number {
  return (
    b.constructions - a.constructions ||
    compare(a.site ?? '', b.site ?? '') ||
    compare(a.kind, b.kind) ||
    compare(a.path, b.path)
  );
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Finds the first frame outside `directories` and, when requested, the first
 * frame outside {@link PARSER_MODULES}. Test files count as sites. If the
 * outside frame belongs to Node.js or a dependency, uses the outermost frame
 * inside `directories` as the site. Paths are relative to the repository root.
 * Skips frames through the function passed as `skip`.
 */
export function stackSite(
  directories: readonly string[],
  withCaller: boolean,
  skip: Parameters<typeof Error.captureStackTrace>[1] = stackSite,
): { site: string; caller: string } {
  const holder: { stack?: string } = {};
  Error.captureStackTrace(holder, skip);
  let outermost: string | undefined;
  let caller: string | undefined;
  for (const line of (holder.stack ?? '').split('\n')) {
    const match = FRAME.exec(line.trim());
    if (match === null) {
      continue;
    }
    const file = relativeToRoot(match[1]!);
    const site = `${file}:${match[2]}`;
    if (withCaller && caller === undefined && !PARSER_MODULES.has(file)) {
      caller = site;
    }
    if (directories.some((directory) => file.startsWith(directory)) && !file.endsWith('.test.ts')) {
      outermost = site;
      continue;
    }
    const loader = file.startsWith('node:') || file.includes('node_modules/');
    const result = loader ? (outermost ?? site) : site;
    return { site: result, caller: caller ?? result };
  }
  return { site: outermost ?? 'unknown', caller: caller ?? 'unknown' };
}

/**
 * The modules whose frames {@link readerSite} skips: this module, the
 * invocation, template, and base node modules, and the substitution pass.
 */
const NODE_MODULES: ReadonlySet<string> = new Set([
  relativeToRoot(import.meta.url),
  `${SHARED_DIRECTORY}query_invocation_node.ts`,
  `${SHARED_DIRECTORY}query_node_base.ts`,
  `${SHARED_DIRECTORY}query_template.ts`,
  `${SHARED_DIRECTORY}substitute_slots.ts`,
]);

/** The first stack frame outside {@link NODE_MODULES}, as `path:line`. */
function readerSite(): string {
  const holder: { stack?: string } = {};
  Error.captureStackTrace(holder, readerSite);
  for (const line of (holder.stack ?? '').split('\n')) {
    const match = FRAME.exec(line.trim());
    if (match === null) {
      continue;
    }
    const file = relativeToRoot(match[1]!);
    if (!NODE_MODULES.has(file)) {
      return `${file}:${match[2]}`;
    }
  }
  return 'unknown';
}

/** The modules whose frames {@link driverSite} skips: this module and the traversal drivers. */
const DRIVER_MODULES: ReadonlySet<string> = new Set([
  relativeToRoot(import.meta.url),
  `${SHARED_DIRECTORY}template_rewrite.ts`,
  `${SHARED_DIRECTORY}compile/rewrite_expression.ts`,
  `${SHARED_DIRECTORY}node_visit.ts`,
]);

/** The first stack frame outside {@link DRIVER_MODULES}, as `path:line`. */
function driverSite(): string {
  const holder: { stack?: string } = {};
  Error.captureStackTrace(holder, driverSite);
  for (const line of (holder.stack ?? '').split('\n')) {
    const match = FRAME.exec(line.trim());
    if (match === null) {
      continue;
    }
    const file = relativeToRoot(match[1]!);
    if (!DRIVER_MODULES.has(file)) {
      return `${file}:${match[2]}`;
    }
  }
  return 'unknown';
}

function relativeToRoot(location: string): string {
  if (location.startsWith(ROOT_URL)) {
    return decodeURIComponent(location.slice(ROOT_URL.length));
  }
  if (location.startsWith(ROOT_PATH)) {
    return location.slice(ROOT_PATH.length);
  }
  return location;
}

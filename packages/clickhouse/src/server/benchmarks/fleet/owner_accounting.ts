import { PreparedStatement } from '@noemata/frames/shared/db/prepared_statement.ts';
import type { EngineCounts } from '@noemata/sql/engine/engine_accounting.ts';
import {
  NodeCounts,
  SHARED_DIRECTORY,
  stackSite,
  type InternedNode,
  type NodeLookupCache,
  type NodeLookupCount,
  type NodeLookupOutcome,
  type NodeLookupSource,
} from '@noemata/sql/node_accounting.ts';
import { QuerySyntaxNode } from '@noemata/sql/query_node.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';

/**
 * What a bracket of the benchmark stands for: one workflow's run, the load of
 * one workflows file, or the resolution of one host frame's view.
 */
export type OwnerKind = 'workflow' | 'file' | 'view';

const OWNER_KINDS: readonly OwnerKind[] = ['workflow', 'file', 'view'];

/** The entries of one node cache at the end of a phase. */
export interface CacheCount {
  /** The node class, with `by text` for its text-key cache, or `QuerySyntax` and its position. */
  label: string;
  entries: number;
  /** Entries the cache held when the recorder first saw it: module constants. */
  preexisting: number;
  /** Entries stored since, up to the end of the phase. */
  inserted: number;
  /** Entries the cache's bound removed, up to the end of the phase. */
  evicted: number;
}

/** The lookups inside the brackets of one phase, summed over the brackets. */
export interface BracketCounts {
  kind: OwnerKind;
  brackets: number;
  /** Lookups of the cached builders that returned a node: hits and misses of `intern`, `text`, and `syntax`. */
  acquisitions: number;
  /** Distinct nodes among a bracket's acquisitions. */
  distinct: number;
  /** Acquired nodes that no later acquisition of the bracket holds as a child. */
  roots: number;
  /** Probe lookups that returned a cached node. */
  probeHits: number;
  /** The most acquisitions of one bracket. */
  maxAcquisitions: number;
}

/** Statement compiles and the prepared statements that instance statements kept of them. */
export interface StatementCounts {
  /** Compiles of an invocation. */
  invocations: number;
  /**
   * Compiles of an instance statement, which can be kept. The other compiles
   * are of a statement node that the run built.
   */
  instanceStatements: number;
  /** Occurrences of an instance statement that its prepared form served without a compile. */
  replayed: number;
  /** Compiles that built a tree: of an instance statement without a matching prepared form, or of another statement node. */
  compiled: number;
  /** Statements over inline tables only, which compile to their parsed form. */
  inline: number;
  /** Compiles of a statement node that no earlier phase compiled. */
  newNodes: number;
  /** Compiles that their instance statement kept as its prepared form. */
  kept: number;
  /**
   * Prepared forms of an instance statement whose query no earlier phase
   * compiled. After the first occurrence, such a statement was built by the
   * occurrence that compiled it.
   */
  keptOnNewNodes: number;
  /** Prepared forms of another view instance that a new prepared form replaced. */
  replacedInstance: number;
  /** Prepared forms of the same view instance that a new one replaced: other reads, or a later discovery. */
  droppedSameInstance: number;
}

/** The acquisitions that one call site made inside the brackets of a phase. */
export interface SiteCount {
  /** The first stack frame outside `packages/sql/src/shared/`, as `path:line`. */
  site: string;
  acquisitions: number;
}

/** The counts of one phase of the benchmark. */
export interface OwnerPhase {
  name: string;
  lookups: NodeLookupCount[];
  caches: CacheCount[];
  brackets: BracketCounts | null;
  statements: StatementCounts;
  /** The work of in-memory statements (`EngineAccounting`). */
  engine: EngineCounts;
  /** The acquisitions by call site, most first; empty unless {@link OwnerAccounting.sampleSites} was on. */
  sites: SiteCount[];
}

/** Interned nodes by the number of distinct workflow brackets that acquired them. */
export interface OwnerDistribution {
  /** Acquired only while files loaded, views resolved, or outside a bracket. */
  none: number;
  one: number;
  /** 2 to 10 workflows. */
  few: number;
  /** More than 10 workflows, and fewer than all. */
  many: number;
  all: number;
}

/** The interned nodes of one class and the brackets that acquired them. */
export interface NodeClassOwners {
  label: string;
  nodes: number;
  /** Distinct pairs of a node and a bracket that acquired it, by bracket kind. */
  pairs: Record<OwnerKind, number>;
  workflows: OwnerDistribution;
}

/** What an {@link OwnerAccounting} recorded. */
export interface OwnerAccountingReport {
  owners: Record<OwnerKind, number>;
  phases: OwnerPhase[];
  classes: NodeClassOwners[];
  /** Distinct statement nodes compiled, and the invocations among them. */
  statementNodes: { all: number; invocations: number };
  /** Invocations by the number of distinct view instances whose compiles their instance statements kept. */
  invocationsByViewInstances: { one: number; more: number };
}

interface CacheTally {
  label: string;
  /** Whether a lookup of a cached builder named the cache; a probe cannot tell a text cache. */
  named: boolean;
  cache: NodeLookupCache;
  preexisting: number;
  inserted: number;
}

function emptyStatements(): StatementCounts {
  return {
    invocations: 0,
    instanceStatements: 0,
    replayed: 0,
    compiled: 0,
    inline: 0,
    newNodes: 0,
    kept: 0,
    keptOnNewNodes: 0,
    replacedInstance: 0,
    droppedSameInstance: 0,
  };
}

function emptyBrackets(kind: OwnerKind): BracketCounts {
  return {
    kind,
    brackets: 0,
    acquisitions: 0,
    distinct: 0,
    roots: 0,
    probeHits: 0,
    maxAcquisitions: 0,
  };
}

/** The label of the cache that holds `node` for lookups of `source`. */
function cacheLabel(source: NodeLookupSource, node: InternedNode): string {
  if (!(node instanceof QueryNodeBase)) {
    return `QuerySyntax ${node.position}`;
  }
  const name = node.constructor.name;
  return source === 'text' ? `${name} by text` : name;
}

/** The class label of an interned node in the owner distribution. */
function classLabel(node: InternedNode): string {
  return node instanceof QueryNodeBase ? node.constructor.name : `QuerySyntax ${node.position}`;
}

/**
 * A recorder for the fleet benchmark that counts, per phase, the entries and
 * evictions of every node cache, the lookups inside each bracket, and the
 * statement compiles that were kept, replayed, or replaced. For every interned
 * node it also keeps which brackets acquired it. It holds every interned node
 * it saw, so a run with it measures no memory.
 */
export class OwnerAccounting extends NodeCounts {
  readonly #sizes: Record<OwnerKind, number>;
  /** The first owner ID of each kind; an owner's ID is the base of its kind plus its index. */
  readonly #bases: Record<OwnerKind, number>;
  /** The ID of acquisitions outside a bracket. */
  readonly #unattributed: number;
  readonly #words: number;
  readonly #caches = new Map<NodeLookupCache, CacheTally>();
  /** The owners that acquired each interned node: one owner ID, or a bitset over the owner IDs. */
  readonly #owners = new Map<InternedNode, number | Uint32Array>();
  readonly #phases: OwnerPhase[] = [];
  #previousLookups = new Map<string, number>();
  #statements = emptyStatements();
  #brackets: BracketCounts | null = null;
  #owner: number;
  #bracketAcquisitions = 0;
  #bracketProbeHits = 0;
  readonly #bracketNodes = new Set<InternedNode>();
  readonly #bracketRoots = new Set<InternedNode>();
  readonly #statementNodes = new Set<QueryNodeBase<string, unknown>>();
  /** The statement nodes that the current phase compiled first. */
  readonly #newStatementNodes = new Set<QueryNodeBase<string, unknown>>();
  /** The acquisitions of the current phase by call site, recorded while {@link sampleSites} is on. */
  readonly #sites = new Map<string, number>();
  #sampling = false;
  /** The view instances whose compiles the instance statement of each invocation kept. */
  readonly #keptInstances = new Map<QueryNodeBase<string, unknown>, Set<object>>();

  constructor(sizes: Record<OwnerKind, number>) {
    super();
    this.#sizes = sizes;
    this.#bases = { workflow: 0, file: sizes.workflow, view: sizes.workflow + sizes.file };
    this.#unattributed = sizes.workflow + sizes.file + sizes.view;
    this.#owner = this.#unattributed;
    this.#words = Math.ceil((this.#unattributed + 1) / 32);
  }

  /**
   * Runs `work` as the bracket of owner `index` of `kind`. Brackets do not
   * nest or overlap, and a phase holds brackets of one kind.
   */
  async within<T>(kind: OwnerKind, index: number, work: () => Promise<T>): Promise<T> {
    this.#owner = this.#bases[kind] + index;
    this.#bracketAcquisitions = 0;
    this.#bracketProbeHits = 0;
    try {
      return await work();
    } finally {
      const brackets = (this.#brackets ??= emptyBrackets(kind));
      brackets.brackets++;
      brackets.acquisitions += this.#bracketAcquisitions;
      brackets.distinct += this.#bracketNodes.size;
      brackets.roots += this.#bracketRoots.size;
      brackets.probeHits += this.#bracketProbeHits;
      brackets.maxAcquisitions = Math.max(brackets.maxAcquisitions, this.#bracketAcquisitions);
      this.#owner = this.#unattributed;
      this.#bracketNodes.clear();
      this.#bracketRoots.clear();
    }
  }

  /** Turns the recording of the call site of every acquisition inside a bracket on or off. */
  sampleSites(sample: boolean): void {
    this.#sampling = sample;
  }

  /** Ends the phase `name`: the counts since the last call become its counts. */
  phase(name: string): void {
    const { lookups } = this.passCounts();
    this.#phases.push({
      name,
      lookups: lookups
        .map((count) => ({
          ...count,
          lookups:
            count.lookups - (this.#previousLookups.get(`${count.source}\0${count.outcome}`) ?? 0),
        }))
        .filter((count) => count.lookups > 0),
      caches: [...this.#caches.values()]
        .map(({ label, cache, preexisting, inserted }) => ({
          label,
          entries: cache.size,
          preexisting,
          inserted,
          evicted: preexisting + inserted - cache.size,
        }))
        .sort((a, b) => b.entries - a.entries || a.label.localeCompare(b.label)),
      brackets: this.#brackets,
      statements: this.#statements,
      engine: this.engine.take(),
      sites: [...this.#sites]
        .map(([site, acquisitions]) => ({ site, acquisitions }))
        .sort((a, b) => b.acquisitions - a.acquisitions || a.site.localeCompare(b.site)),
    });
    this.#previousLookups = new Map(
      lookups.map((count) => [`${count.source}\0${count.outcome}`, count.lookups]),
    );
    this.#brackets = null;
    this.#statements = emptyStatements();
    this.#newStatementNodes.clear();
    this.#sites.clear();
  }

  override recordLookup(
    source: NodeLookupSource,
    outcome: NodeLookupOutcome,
    node?: InternedNode,
    cache?: NodeLookupCache,
  ): void {
    super.recordLookup(source, outcome);
    if (node === undefined || cache === undefined) {
      return;
    }
    let tally = this.#caches.get(cache);
    if (tally === undefined) {
      tally = {
        label: cacheLabel(source, node),
        named: source !== 'probe',
        cache,
        preexisting: cache.size - (outcome === 'miss' ? 1 : 0),
        inserted: 0,
      };
      this.#caches.set(cache, tally);
    } else if (!tally.named && source !== 'probe') {
      tally.label = cacheLabel(source, node);
      tally.named = true;
    }
    if (outcome === 'miss') {
      tally.inserted++;
    }
    if (source === 'probe') {
      this.#bracketProbeHits++;
      // A probe reads a node that a cached builder acquired; it adds no owner.
      if (!this.#owners.has(node)) {
        this.#owners.set(node, this.#unattributed);
      }
      return;
    }
    this.#acquire(node);
  }

  override recordCall(node: QueryNodeBase<string, unknown>, method: string, kept: boolean): void {
    if (method === 'inlineStatement') {
      this.#statements.inline++;
      return;
    }
    if (method !== 'compileStatement' && method !== 'compileInstanceStatement') {
      return;
    }
    if (method === 'compileInstanceStatement') {
      this.#statements.instanceStatements++;
    }
    if (!this.#statementNodes.has(node)) {
      this.#statementNodes.add(node);
      this.#newStatementNodes.add(node);
    }
    if (this.#newStatementNodes.has(node)) {
      this.#statements.newNodes++;
    }
    if (QueryInvocationNode.is(node)) {
      this.#statements.invocations++;
    }
    if (kept) {
      this.#statements.replayed++;
    } else {
      this.#statements.compiled++;
    }
  }

  override recordPrepared(
    invocation: QueryNodeBase<string, unknown>,
    replaced: object | null,
    prepared: object,
  ): void {
    if (!(prepared instanceof PreparedStatement)) {
      return;
    }
    this.#statements.kept++;
    if (!this.#statementNodes.has(invocation) || this.#newStatementNodes.has(invocation)) {
      this.#statements.keptOnNewNodes++;
    }
    const { instance } = prepared;
    let instances = this.#keptInstances.get(invocation);
    if (instances === undefined) {
      instances = new Set();
      this.#keptInstances.set(invocation, instances);
    }
    instances.add(instance);
    if (replaced instanceof PreparedStatement) {
      if (replaced.instance === instance) {
        this.#statements.droppedSameInstance++;
      } else {
        this.#statements.replacedInstance++;
      }
    }
  }

  /** The counts of the ended phases and the owners of every interned node. */
  owners(): OwnerAccountingReport {
    const classes = new Map<string, NodeClassOwners>();
    const total = this.#classOwners('all classes');
    const workflows = this.#sizes.workflow;
    for (const [node, owners] of this.#owners) {
      const label = classLabel(node);
      let entry = classes.get(label);
      if (entry === undefined) {
        entry = this.#classOwners(label);
        classes.set(label, entry);
      }
      const counts = this.#ownerCounts(owners);
      const bucket: keyof OwnerDistribution =
        counts.workflow === 0
          ? 'none'
          : counts.workflow === 1
            ? 'one'
            : counts.workflow === workflows
              ? 'all'
              : counts.workflow <= 10
                ? 'few'
                : 'many';
      for (const row of [entry, total]) {
        row.nodes++;
        row.workflows[bucket]++;
        for (const kind of OWNER_KINDS) {
          row.pairs[kind] += counts[kind];
        }
      }
    }
    let more = 0;
    for (const instances of this.#keptInstances.values()) {
      if (instances.size > 1) {
        more++;
      }
    }
    let invocations = 0;
    for (const node of this.#statementNodes) {
      if (QueryInvocationNode.is(node)) {
        invocations++;
      }
    }
    return {
      owners: this.#sizes,
      phases: this.#phases,
      classes: [
        total,
        ...[...classes.values()].sort(
          (a, b) => b.nodes - a.nodes || a.label.localeCompare(b.label),
        ),
      ],
      statementNodes: { all: this.#statementNodes.size, invocations },
      invocationsByViewInstances: { one: this.#keptInstances.size - more, more },
    };
  }

  #classOwners(label: string): NodeClassOwners {
    return {
      label,
      nodes: 0,
      pairs: { workflow: 0, file: 0, view: 0 },
      workflows: { none: 0, one: 0, few: 0, many: 0, all: 0 },
    };
  }

  /** Adds the current owner to `node`, and `node` to the bracket's nodes and roots. */
  #acquire(node: InternedNode): void {
    const owner = this.#owner;
    const owners = this.#owners.get(node);
    if (owners === undefined) {
      this.#owners.set(node, owner);
    } else if (typeof owners !== 'number') {
      owners[owner >>> 5]! |= 1 << (owner & 31);
    } else if (owners !== owner) {
      const set = new Uint32Array(this.#words);
      set[owners >>> 5]! |= 1 << (owners & 31);
      set[owner >>> 5]! |= 1 << (owner & 31);
      this.#owners.set(node, set);
    }
    if (owner === this.#unattributed) {
      return;
    }
    this.#bracketAcquisitions++;
    if (this.#sampling) {
      // The recorder's own frames end at `recordLookup`.
      const { site } = stackSite([SHARED_DIRECTORY], false, OwnerAccounting.prototype.recordLookup);
      this.#sites.set(site, (this.#sites.get(site) ?? 0) + 1);
    }
    this.#bracketNodes.add(node);
    this.#bracketRoots.add(node);
    if (node instanceof QueryNodeBase) {
      for (const child of node.children()) {
        this.#bracketRoots.delete(child);
        // The leaf of an interned syntax is not looked up; the lookup returned its syntax.
        if (child instanceof QuerySyntaxNode) {
          this.#bracketRoots.delete(child.body.syntax);
        }
      }
    }
  }

  /** The owners of each kind in `owners`. */
  #ownerCounts(owners: number | Uint32Array): Record<OwnerKind, number> {
    const counts = { workflow: 0, file: 0, view: 0 };
    const count = (owner: number) => {
      for (const kind of OWNER_KINDS) {
        const base = this.#bases[kind];
        if (owner >= base && owner < base + this.#sizes[kind]) {
          counts[kind]++;
        }
      }
    };
    if (typeof owners === 'number') {
      count(owners);
      return counts;
    }
    for (let word = 0; word < owners.length; word++) {
      let bits = owners[word]!;
      while (bits !== 0) {
        const bit = 31 - Math.clz32(bits);
        count(word * 32 + bit);
        bits &= ~(1 << bit);
      }
    }
    return counts;
  }
}

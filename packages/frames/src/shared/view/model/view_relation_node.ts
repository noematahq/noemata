import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { TableSourceAnalysis } from '@noemata/sql/compile/table_source.ts';
import { q, type QueryExpressionNode, type CachedQuery } from '@noemata/sql/query_node.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { PreparedTableScalars } from '@noemata/sql/compile/table_scalars.ts';
import type { ViewTaggedQuery } from '@noemata/frames-schema/view/view_from.ts';
import { pathToFrameDocumentId } from '@noemata/frames-store/get_frame_paths.ts';
import type { ViewFromRelation, ViewFromTemplate } from '../../db/lower_view_relation.ts';
import type { ResolvedResourceEntry } from '../../db/resources/declared_resources.ts';
import type { ResourceNode } from '../../db/resources/resource_node.ts';
import { withAliasedViewFromRoot, withViewFromRoot } from '../resolve/view_from.ts';
import { ViewResolutionError } from '../resolve/view_resolution_error.ts';
import type { ViewDialect } from '../measure/view_dialect.ts';
import type { MergedDocument } from '../../document/merged_document.ts';
import type { ViewScope, ViewInvocationValues } from './view_scope.ts';
import { declaredTableLevel, pendingTableLevel, type DeclaredTable } from './declared_table.ts';
import {
  assertNoShadowedColumn,
  assertParses,
  chainColumnReads,
  entryNodes,
} from './entry_checks.ts';
import {
  holdsMeasure,
  prepareScalars,
  type ViewExpressionScalarNode,
  type ViewScalarNode,
} from './view_scalar_node.ts';
import type { ViewNode } from './view_node.ts';

/** The series shape of a `timeseries` table, resolved through its chain. */
export interface ViewRelationTimeseries {
  identity: readonly QueryExpressionNode[];
  accumulationStart?: QueryExpressionNode;
  /** See the authored `timeseries.descriptive`. */
  descriptive?: readonly QueryExpressionNode[];
}

/**
 * The series shape a `timeseries` entry states. An entry that extends another
 * table states only what it changes, so each field is optional until the
 * chain resolves it.
 */
export type ViewRelationEntryTimeseries = Partial<ViewRelationTimeseries>;

/** What an import adds to each table it takes: its `where` and its `with`. */
export interface ViewRelationAdditions {
  where: readonly QueryExpressionNode[];
  scalars: ReadonlyMap<string, ViewScalarNode>;
}

/** What a `tables` entry states or adds to the table its `from` names. */
export interface ViewRelationEntry extends ViewRelationAdditions {
  /** The values the entry binds to its base's parameters, by parameter name. */
  params: ReadonlyMap<string, ViewScalarNode>;
  /** The parameters a `parameterized_table` entry declares. */
  parameters: readonly string[];
  timestamp: QueryExpressionNode | undefined;
  /** The series shape the entry states; partial under `{ extend }`. */
  timeseries: ViewRelationEntryTimeseries | undefined;
  /** The tagged `from` the entry reads, with its root as authored. */
  relation: ViewTaggedQuery | undefined;
  /** Whether `from` is `{ extend }`, which merges the base's series shape field-wise. */
  extendsShape: boolean;
  disableAutoScope: boolean;
}

/**
 * Where a view table comes from: a declaration reads a physical table, a
 * derivation adds to another table of its view under a new name, and an
 * import adds to an imported table under that table's name.
 *
 * A declaration's `declared` is the enabled `table` entry that the entry's
 * `from` names among the resources files of its frame, whose physical table
 * is then `table`. It is `null` when the frame hosts no enabled `table` entry
 * of that name; the table's columns are then those of the database's
 * catalog.
 */
export type ViewRelationOrigin =
  | { declaration: { table: string; declared: DeclaredTable | null } }
  | { derivation: { base: ViewRelationNode } }
  | { import: { base: ViewRelationNode } };

export type ViewRelationKind = 'declaration' | 'derivation' | 'import';

/** An empty definition map. Never mutated: tables copy into a new map when they add to it. */
const NO_SCALARS: ReadonlyMap<string, ViewScalarNode> = new Map();

const NO_ADDITIONS: Omit<ViewRelationEntry, keyof ViewRelationAdditions> = {
  params: NO_SCALARS,
  parameters: [],
  timestamp: undefined,
  timeseries: undefined,
  relation: undefined,
  extendsShape: false,
  disableAutoScope: false,
};

/** The host route of a resources file: the route the file is under, with its scope and values. */
export interface ResourceHost {
  /** Frame id of the route that holds the resources file. */
  readonly frameId: string;
  readonly scope: ViewScope;
  readonly values: ViewInvocationValues;
}

/** The entries of one hosted resources file that name one relation. */
export interface HostedResourceEntries {
  /** Workspace path of the resources file. */
  readonly path: string;
  readonly host: ResourceHost;
  readonly entries: readonly ResolvedResourceEntry[];
}

/**
 * What a relation builds its resources from: the entries of the resources
 * files its frame hosts, in file path order, or the published relation whose
 * resources a relation of a local store's view reads.
 */
export type RelationResources =
  { readonly hosted: readonly HostedResourceEntries[] } | { readonly published: ViewRelationNode };

/** The sources of a relation no resources file names. */
export const NO_RELATION_RESOURCES: RelationResources = { hosted: [] };

/** The scalars {@link ViewRelationNode.lower} returned. */
interface LoweredScalars {
  readonly scalars: ReadonlyMap<string, ViewExpressionScalarNode>;
  /** Whether the classification of the scalars extends the base's. */
  readonly extendsBase: boolean;
  /** See {@link ViewRelationNode.preparation}. */
  prepared: PreparedTableScalars | undefined;
}

/**
 * One named relation of a view, built once per entry and base by
 * `resolveViewNode` for one dialect. Each `tables` entry and each table an import
 * takes has its own node. Derivations and imports reference a base and keep
 * only their entry's additions. Relations in a chain share the declaring
 * entry's predicates, scalar nodes, and series shape. The node's body is its
 * entry; its facts include the lowered measures, their classification, and
 * the template of its tagged `from`.
 */
export class ViewRelationNode extends QueryObjectNode<'view_relation', ViewRelationEntry> {
  readonly name: string;
  readonly origin: ViewRelationOrigin;
  /**
   * The frame document whose `tables` or `imports` entry created this relation.
   */
  readonly document: MergedDocument<'frame_definition'>;
  /** The physical table at the root of the chain. */
  readonly table: string;
  /**
   * The `table` entry that declares {@link table}: the one the declaration at
   * the root of the chain binds (see {@link ViewRelationOrigin}). `null` when
   * no enabled entry declares the root, whose columns are then the catalog's.
   */
  readonly declared: DeclaredTable | null;
  /**
   * The tagged `from` the relation reads, with the base's source at its root.
   * A derivation with its own tagged `from` over a declared table reads the
   * level that selects the declared columns at its root
   * (`declaredTableLevel`), under the table's name as its alias.
   */
  readonly relation: ViewTaggedQuery | undefined;
  /**
   * The level that reads {@link table} as the next publication leaves it
   * (`pendingTableLevel`), for a relation that reads a pending declared
   * table directly (`DeclaredTable.pending`). The relation's CTE selects
   * `FROM` this level in place of the table, and the relation keeps what a
   * direct read of a declared table has: its {@link declaredColumns} and
   * its route predicates. `undefined` for every other relation.
   */
  readonly pendingLevel: ViewTaggedQuery | undefined;
  readonly timestamp: QueryExpressionNode | undefined;
  /** The series shape the chain resolves to, complete with its identity; `undefined` for a relation of rows. */
  readonly timeseries: ViewRelationTimeseries | undefined;
  /** The parameters no entry of the chain bound; the relation is abstract while any remain. */
  readonly parameters: readonly string[];
  /** Whether this entry or one of its bases opted out of route-param auto-scoping. */
  readonly disableAutoScope: boolean;
  /**
   * The dialect `resolveViewNode` checked the entry with. The relation's facts
   * read its SQL dialect, and {@link lower} lowers by its measure lowering.
   */
  readonly dialect: ViewDialect;
  /** What {@link resources} are built from. */
  readonly resourceSources: RelationResources;
  #frame: string | undefined;
  /** See {@link view}. */
  #view: ViewNode | undefined;
  #resources: readonly ResourceNode[] | undefined;
  #reachableResources: readonly ResourceNode[] | undefined;
  #where: readonly QueryExpressionNode[] | undefined;
  #predicate: QueryExpressionNode | undefined | null = null;
  #scalars: ReadonlyMap<string, ViewScalarNode> | undefined;
  #lineage: readonly string[] | undefined;
  #fromOwner: ViewRelationNode | undefined;
  #lowered: LoweredScalars | undefined;
  /** See {@link fromTemplate}. */
  #fromTemplate: { readonly value: ViewFromTemplate | undefined } | undefined;
  /** See {@link fromRelation}. */
  #fromRelation: { readonly value: ViewFromRelation | undefined } | undefined;
  /** See {@link resourceSource}. */
  #resourceSource: TableSourceAnalysis | undefined;
  /** See {@link columnReads}. */
  #columnReads: ReadonlySet<string> | undefined;

  constructor(
    name: string,
    origin: ViewRelationOrigin,
    entry: ViewRelationEntry,
    parameters: readonly string[],
    document: MergedDocument<'frame_definition'>,
    dialect: ViewDialect,
    resourceSources: RelationResources,
  ) {
    super('view_relation', entry);
    this.name = name;
    this.origin = origin;
    this.document = document;
    this.parameters = parameters;
    this.dialect = dialect;
    this.resourceSources = resourceSources;
    let timeseries: ViewRelationEntryTimeseries | undefined;
    if ('declaration' in origin) {
      this.table = origin.declaration.table;
      const { declared } = origin.declaration;
      this.declared = declared;
      this.relation = entry.relation;
      this.pendingLevel =
        entry.relation === undefined && declared !== null && declared.pending !== null
          ? pendingTableLevel(declared, dialect.pendingTables)
          : undefined;
      this.timestamp = entry.timestamp;
      timeseries = entry.timeseries;
      this.disableAutoScope = entry.disableAutoScope;
    } else if ('import' in origin) {
      const { base } = origin.import;
      this.table = base.table;
      this.declared = base.declared;
      this.relation = base.relation;
      this.pendingLevel = base.pendingLevel;
      this.timestamp = base.timestamp;
      timeseries = base.timeseries;
      this.disableAutoScope = base.disableAutoScope;
    } else {
      const { base } = origin.derivation;
      this.table = base.table;
      this.declared = base.declared;
      this.relation =
        entry.relation === undefined
          ? base.relation
          : base.relation !== undefined || base.declared === null
            ? withViewFromRoot(entry.relation, base.relation ?? base.table)
            : withAliasedViewFromRoot(
                entry.relation,
                declaredTableLevel(base.declared, dialect.pendingTables),
                base.declared.name,
              );
      this.pendingLevel = entry.relation === undefined ? base.pendingLevel : undefined;
      this.timestamp = entry.timestamp ?? base.timestamp;
      timeseries = entry.extendsShape
        ? inheritTimeseries(entry.timeseries, base.timeseries)
        : (entry.timeseries ?? base.timeseries);
      this.disableAutoScope = entry.disableAutoScope || base.disableAutoScope;
    }
    // Resolve and validate the shape when creating the table. Preserve the
    // base object's identity when the table inherits its shape; measure
    // lowering uses that identity to find newly added measures.
    const base = baseOf(origin);
    this.timeseries =
      timeseries === undefined
        ? undefined
        : base !== undefined && timeseries === base.timeseries
          ? base.timeseries
          : completeTimeseries(name, this.timestamp, timeseries);
  }

  /**
   * Passes the entry, the document, the resource sources, and each kept
   * value that holds a node to `mark`: the view, the resources, the
   * predicates, the scalars, the lowered scalars, and the template and the
   * relation of the `from`. It does not pass the resource source.
   */
  override markInterned(mark: InternedMark): void {
    mark.value(this.body);
    this.document.markInterned(mark);
    mark.value(this.relation);
    mark.value(this.pendingLevel);
    mark.value(this.timestamp);
    mark.value(this.timeseries);
    mark.value(this.resourceSources);
    mark.value(this.#view);
    mark.value(this.#resources);
    mark.value(this.#reachableResources);
    mark.value(this.#where);
    mark.value(this.#predicate);
    mark.value(this.#scalars);
    mark.value(this.#fromOwner);
    mark.value(this.#lowered);
    mark.value(this.#fromTemplate);
    mark.value(this.#fromRelation);
    // The functions of the resource source read the `from` relation, which the line above passes.
  }

  /** What this table's entry states or adds. */
  get entry(): ViewRelationEntry {
    return this.body;
  }

  /**
   * The relation's name, origin, entry, dialect name, and resource sources.
   * Like a view's key, the key does not hold the path of the document that
   * authored the entry.
   */
  protected override keyContent(): unknown {
    return [this.name, this.origin, this.body, this.dialect.query.name, this.resourceSources];
  }

  /**
   * The frame document ID of {@link document}.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * result of the first read, which depends on the document's path alone.
   * The relation node owns it.
   */
  get frame(): string {
    return (this.#frame ??= pathToFrameDocumentId(this.document.path));
  }

  /**
   * The resources declared on this relation, which `build` builds from
   * {@link resourceSources} on the first read; see `relationResources`.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node alone, and `relationResources`
   * is the one function passed. The relation node owns the entry, and
   * {@link releaseResources} releases it.
   */
  resources(
    build: (relation: ViewRelationNode) => readonly ResourceNode[],
  ): readonly ResourceNode[] {
    this.recordCall('resources', this.#resources !== undefined);
    return (this.#resources ??= build(this));
  }

  /**
   * Disposes the resources that {@link resources} built from the resources
   * files the frame hosts, and releases both resource lists. The view node
   * that holds the relation calls it at its own disposal. The resources of a
   * published relation belong to the view node of that relation.
   */
  releaseResources(): void {
    const resources = this.#resources;
    this.#resources = undefined;
    this.#reachableResources = undefined;
    if (resources !== undefined && 'hosted' in this.resourceSources) {
      for (const resource of resources) {
        resource[Symbol.dispose]();
      }
    }
  }

  /**
   * The cached builders of the interning table that holds the query nodes the
   * relation lowers to: the builders of the document that authors it
   * (`DocumentDefinitionNode.cached`).
   */
  get cached(): CachedQuery {
    return this.document.definitionNode.cached;
  }

  /**
   * The view node that holds the relation. The view node sets it when it is
   * built, and a relation belongs to one view node.
   */
  get view(): ViewNode {
    if (this.#view === undefined) {
      throw new Error(`The relation "${this.name}" belongs to no view node.`);
    }
    return this.#view;
  }

  /** Sets {@link view}; called by the view node that holds the relation. */
  adopt(view: ViewNode): void {
    this.#view = view;
  }

  /**
   * The resources reachable through this relation's chain, which `build`
   * collects on the first read; see `reachableBindings`.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node and its bases alone, and
   * `reachableBindings` is the one function passed. The relation node owns
   * the entry, and {@link releaseResources} releases it.
   */
  reachableResources(
    build: (relation: ViewRelationNode) => readonly ResourceNode[],
  ): readonly ResourceNode[] {
    this.recordCall('reachableResources', this.#reachableResources !== undefined);
    return (this.#reachableResources ??= build(this));
  }

  /**
   * The column types of {@link declared} by column name, for a relation that
   * reads its declared physical table directly: the columns its CTE projects
   * in place of `*`. `undefined` for a relation whose root has no
   * declaration, and for a relation with a tagged `from`, whose levels select
   * the declared columns themselves.
   */
  get declaredColumns(): ReadonlyMap<string, string> | undefined {
    return this.declared === null || this.relation !== undefined
      ? undefined
      : this.declared.columns;
  }

  /**
   * The tagged level that the relation's CTE selects `FROM`: {@link relation},
   * or {@link pendingLevel} for a relation that reads a pending declared
   * table directly. `undefined` for a relation whose CTE selects from
   * {@link table}.
   */
  get fromLevel(): ViewTaggedQuery | undefined {
    return this.relation ?? this.pendingLevel;
  }

  /** How the table was authored: a declaration, a derivation, or an import. */
  get originKind(): ViewRelationKind {
    return 'declaration' in this.origin
      ? 'declaration'
      : 'derivation' in this.origin
        ? 'derivation'
        : 'import';
  }

  /** The table this one adds to; `undefined` for a declaration. */
  get base(): ViewRelationNode | undefined {
    return baseOf(this.origin);
  }

  /**
   * The chain's predicates: an import's additions come first, then each
   * entry's predicates from the declaration down.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node and its bases alone. The
   * relation node owns it.
   */
  get where(): readonly QueryExpressionNode[] {
    if (this.#where === undefined) {
      const { base, entry } = this;
      this.#where =
        base === undefined
          ? entry.where
          : entry.where.length === 0
            ? base.where
            : this.originKind === 'import'
              ? [...entry.where, ...base.where]
              : [...base.where, ...entry.where];
    }
    return this.#where;
  }

  /**
   * The chain's predicates combined into one node, or `undefined` when none
   * exist.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node and its bases alone. The
   * relation node owns it.
   */
  get predicate(): QueryExpressionNode | undefined {
    if (this.#predicate === null) {
      const { base, where } = this;
      this.#predicate =
        base !== undefined && where === base.where
          ? base.predicate
          : where.length === 0
            ? undefined
            : where.reduce((left, right) => q.uncached.binary(left, { and: {} }, right));
    }
    return this.#predicate;
  }

  /**
   * The chain's scalar definitions by name, shared with the base when this
   * entry adds none. An import's additions come first; a derivation's bound
   * parameters and `with` follow the base's.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node and its bases alone. The
   * relation node owns it.
   */
  get scalars(): ReadonlyMap<string, ViewScalarNode> {
    if (this.#scalars === undefined) {
      const { base, entry } = this;
      if (base === undefined) {
        this.#scalars = entry.scalars;
      } else if (entry.scalars.size === 0 && entry.params.size === 0) {
        this.#scalars = base.scalars;
      } else if (this.originKind === 'import') {
        this.#scalars = mergedScalars(entry.scalars, base.scalars);
      } else {
        this.#scalars = mergedScalars(base.scalars, entry.params, entry.scalars);
      }
    }
    return this.#scalars;
  }

  /**
   * The chain's scalars with each measure lowered by the dialect's measure
   * lowering. A relation that adds no scalar to its base shares the base's
   * lowered scalars. A relation with its base's series shape lowers only the
   * measures its entry adds and adds them to the base's lowered scalars, so
   * the base's lowered nodes and their facts are shared down the chain. A
   * relation that restates the shape lowers every measure of the chain.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node, its bases and its dialect
   * alone. The relation node owns it.
   */
  lower(): ReadonlyMap<string, ViewExpressionScalarNode> {
    return ViewRelationNode.#lower(this).scalars;
  }

  /**
   * The classification of the {@link lower | lowered} scalars. A relation
   * that shares its base's lowered scalars shares the base's classification,
   * and one that adds to them classifies only what it adds or changes.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result beside the lowered scalars it classifies. The relation node
   * owns it.
   */
  preparation(): PreparedTableScalars {
    const lowered = ViewRelationNode.#lower(this);
    this.recordCall('preparation', lowered.prepared !== undefined);
    if (lowered.prepared === undefined) {
      const { base } = this;
      lowered.prepared =
        base !== undefined && lowered.scalars === base.lower()
          ? base.preparation()
          : prepareScalars(
              this.cached,
              this.name,
              lowered.scalars,
              this.dialect.query,
              lowered.extendsBase ? base?.preparation() : undefined,
            );
    }
    return lowered.prepared;
  }

  /** The lowered scalars of `node`, kept on the node on the first call. */
  static #lower(node: ViewRelationNode): LoweredScalars {
    let lowered = node.#lowered;
    node.recordCall('lower', lowered !== undefined);
    if (lowered === undefined) {
      lowered = { ...ViewRelationNode.#lowerScalars(node), prepared: undefined };
      node.#lowered = lowered;
    }
    return lowered;
  }

  /** The scalars of `node` after lowering its measures. */
  static #lowerScalars(node: ViewRelationNode): Pick<LoweredScalars, 'scalars' | 'extendsBase'> {
    const { base, entry } = node;
    const sameShape =
      base !== undefined &&
      node.timestamp === base.timestamp &&
      node.timeseries === base.timeseries;
    if (sameShape && node.scalars === base.scalars) {
      return { scalars: base.lower(), extendsBase: true };
    }
    if (!holdsMeasure(node.scalars)) {
      // TypeScript cannot narrow a `Map`'s value type in place, so the walk
      // above stands in for the assertion.
      return {
        scalars: node.scalars as ReadonlyMap<string, ViewExpressionScalarNode>,
        extendsBase: base !== undefined,
      };
    }
    const { measures } = node.dialect;
    if (!sameShape) {
      return { scalars: measures(node, node.scalars), extendsBase: false };
    }
    const inherited = base.lower();
    const own = measures(node, mergedScalars(entry.params, entry.scalars));
    // The chain's order: an import's additions come first, a derivation's last.
    // A helper both emit keeps the first entry, so the shared one stays shared.
    const [first, second] = node.originKind === 'import' ? [own, inherited] : [inherited, own];
    const scalars = new Map(first);
    second.forEach((scalar, name) => {
      if (!scalars.has(name)) {
        scalars.set(name, scalar);
      }
    });
    return { scalars, extendsBase: true };
  }

  /**
   * The nearest table of the chain that states the {@link fromLevel} this
   * table reads: the table itself for a declaration or a derivation with its
   * own tagged `from`, and its base's otherwise. Facts of the level are
   * read from this table, so every table that reads one level shares them.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node and its bases alone. The
   * relation node owns it.
   */
  get fromOwner(): ViewRelationNode {
    if (this.#fromOwner === undefined) {
      const { base, fromLevel } = this;
      this.#fromOwner = base === undefined || base.fromLevel !== fromLevel ? this : base.fromOwner;
    }
    return this.#fromOwner;
  }

  /**
   * The template of this relation's {@link fromLevel}, which `compute` builds
   * on the first read (`relationTemplateOf` in `lower_view_relation.ts`), or
   * `undefined` for a relation that reads its physical table. Read it from
   * the {@link fromOwner}, so relations that read one `from` share it.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node alone. The relation node owns it.
   */
  fromTemplate(
    compute: (relation: ViewRelationNode) => ViewFromTemplate | undefined,
  ): ViewFromTemplate | undefined {
    this.recordCall('fromTemplate', this.#fromTemplate !== undefined);
    return (this.#fromTemplate ??= { value: compute(this) }).value;
  }

  /**
   * This relation's {@link fromLevel} under a reading query without a window, with the
   * levels that read the reading query's window, which `compute` builds on
   * the first read (`viewRelationOf` in `lower_view_relation.ts`);
   * `undefined` for a relation that reads its physical table. Read it from
   * the {@link fromOwner}.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node alone. The relation node owns it.
   */
  fromRelation(
    compute: (relation: ViewRelationNode) => ViewFromRelation | undefined,
  ): ViewFromRelation | undefined {
    this.recordCall('fromRelation', this.#fromRelation !== undefined);
    return (this.#fromRelation ??= { value: compute(this) }).value;
  }

  /**
   * The source analysis of this table in the dialect it was built with,
   * which `compute` builds on the first read (`relationSourceOf` in
   * `resource_table_source.ts`). Read it from the {@link fromOwner}.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node alone. The relation node owns it.
   */
  resourceSource(
    compute: (relation: ViewRelationNode) => TableSourceAnalysis,
  ): TableSourceAnalysis {
    this.recordCall('resourceSource', this.#resourceSource !== undefined);
    return (this.#resourceSource ??= compute(this));
  }

  /**
   * The column names the chain's predicates, scalars, and series fields
   * read, nested subqueries included, with each qualified read also as its
   * leaf. A relation that extends this one checks its new scalars against
   * them.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node and its bases alone. The
   * relation node owns it.
   */
  get columnReads(): ReadonlySet<string> {
    this.recordCall('columnReads', this.#columnReads !== undefined);
    return (this.#columnReads ??= chainColumnReads(this));
  }

  /**
   * The names of the tables this one derives from, nearest first. An entry
   * with its own tagged `from` starts a new lineage, because a join or nested
   * query may add or remove rows.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the node and its bases alone. The
   * relation node owns it.
   */
  get lineage(): readonly string[] {
    if (this.#lineage === undefined) {
      const { base, entry } = this;
      this.#lineage =
        base === undefined
          ? []
          : this.originKind === 'import'
            ? base.lineage
            : entry.relation !== undefined
              ? []
              : [base.name, ...base.lineage];
    }
    return this.#lineage;
  }
}

/**
 * Creates the view table for `entry` under `name`, authored by `document`.
 * Authored SQL must parse for `dialect`. A derivation or import can bind only
 * parameters its base leaves unbound. Its scalars cannot redefine a scalar
 * or parameter in the base chain (R1), or match a column read in the chain
 * (R2).
 */
export function createViewRelation(
  name: string,
  origin: ViewRelationOrigin,
  entry: ViewRelationEntry,
  document: MergedDocument<'frame_definition'>,
  dialect: ViewDialect,
  resources: RelationResources,
): ViewRelationNode {
  for (const { field, node } of entryNodes(entry)) {
    assertParses(name, field, node, dialect.query);
  }
  const parameters = resolveParameters(name, origin, entry);
  const base = baseOf(origin);
  if (base !== undefined) {
    assertNoShadowedColumn(name, base, entry);
  }
  return new ViewRelationNode(name, origin, entry, parameters, document, dialect, resources);
}

/** The entry of an import's additions: its `where` and `with` over an imported base. */
export function additionsEntry(additions: ViewRelationAdditions): ViewRelationEntry {
  return { ...NO_ADDITIONS, ...additions };
}

/** The entry of an import's `tables` map: parameter bindings and an opt-out over an imported base. */
export function boundEntry(
  params: ReadonlyMap<string, ViewScalarNode>,
  disableAutoScope: boolean,
): ViewRelationEntry {
  return { ...NO_ADDITIONS, where: [], scalars: NO_SCALARS, params, disableAutoScope };
}

/**
 * The definitions of `maps` in one map, as `new Map([...maps[0], ...maps[1]])`
 * builds it, without the entry lists: each name in the position of its first
 * occurrence, with the definition of the last map that holds it.
 */
export function mergedScalars<S extends ViewScalarNode>(
  ...maps: ReadonlyMap<string, S>[]
): Map<string, S> {
  const merged = new Map<string, S>();
  for (const map of maps) {
    map.forEach((scalar, name) => {
      merged.set(name, scalar);
    });
  }
  return merged;
}

function baseOf(origin: ViewRelationOrigin): ViewRelationNode | undefined {
  return 'declaration' in origin
    ? undefined
    : 'derivation' in origin
      ? origin.derivation.base
      : origin.import.base;
}

/** The parameters `entry` leaves unbound, after the R1 checks against the base. */
function resolveParameters(
  name: string,
  origin: ViewRelationOrigin,
  entry: ViewRelationEntry,
): readonly string[] {
  const base = baseOf(origin);
  if (base === undefined) {
    return entry.parameters;
  }
  const unbound = new Set(base.parameters);
  for (const parameter of entry.params.keys()) {
    if (!unbound.delete(parameter)) {
      throw new ViewResolutionError({ kind: 'unknown_parameter', table: name, name: parameter });
    }
  }
  const scalars = base.scalars;
  for (const scalar of entry.scalars.keys()) {
    if (scalars.has(scalar) || unbound.has(scalar)) {
      throw new ViewResolutionError({ kind: 'redefined_scalar', table: name, name: scalar });
    }
  }
  return unbound.size === 0 && entry.parameters.length === 0
    ? entry.parameters
    : [...unbound, ...entry.parameters];
}

/**
 * An extending table's series shape: its base's, with each field the entry
 * restates replacing the base's. A pack can narrow one part of an inherited
 * shape, such as keying an imported metrics stream on its host, without
 * restating `timestamp` and `accumulation_start`.
 */
function inheritTimeseries(
  child: ViewRelationEntryTimeseries | undefined,
  base: ViewRelationEntryTimeseries | undefined,
): ViewRelationEntryTimeseries | undefined {
  if (child === undefined || base === undefined) {
    return child ?? base;
  }
  const identity = child.identity ?? base.identity;
  const accumulationStart = child.accumulationStart ?? base.accumulationStart;
  const descriptive = child.descriptive ?? base.descriptive;
  return {
    ...(identity !== undefined ? { identity } : {}),
    ...(accumulationStart !== undefined ? { accumulationStart } : {}),
    ...(descriptive !== undefined ? { descriptive } : {}),
  };
}

/**
 * The series shape a `timeseries` table ends up with once the chain has
 * filled in what the entry inherits. A `timeseries` entry may leave `identity`
 * and `timestamp` to its base, but the table needs both, because a measure on
 * a series without them has nothing to partition or order by.
 */
function completeTimeseries(
  name: string,
  timestamp: QueryExpressionNode | undefined,
  timeseries: ViewRelationEntryTimeseries,
): ViewRelationTimeseries {
  const { identity } = timeseries;
  const missing = [
    ...(identity === undefined || identity.length === 0 ? ['identity'] : []),
    ...(timestamp === undefined ? ['timestamp'] : []),
  ];
  if (identity !== undefined && missing.length === 0) {
    return { ...timeseries, identity };
  }
  throw new ViewResolutionError({ kind: 'incomplete_timeseries', table: name, missing });
}

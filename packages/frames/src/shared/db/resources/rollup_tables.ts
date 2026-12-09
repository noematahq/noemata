import type { InstalledRollup } from '@noemata/db/resources/installed_resources.ts';
import { levelNames } from '@noemata/sql/compile/references.ts';
import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import type { ViewExpressionScalarNode } from '../../view/model/view_scalar_node.ts';
import { conjunctsOf } from './definition_keys.ts';
import type { InstalledResourcesNode } from './installed_resources_node.ts';
import { reachableBindings } from './relation_resources.ts';
import type { ResourceNode } from './resource_node.ts';
import type { RollupOffer, RollupOfferVariant } from './rollup_offer.ts';
import type { TableDiscovery } from './stored_column_tables.ts';

/** A variant that installation accepts, with its grain, hash and target. */
export type AcceptedRollupVariant = Extract<RollupOfferVariant, { readonly hash: string }>;

/** An installed rollup and the variant of its declaration's offer it was installed from. */
export interface JoinedRollupVariant {
  readonly installed: InstalledRollup;
  readonly variant: AcceptedRollupVariant;
}

/**
 * The installed rollups of one declaration joined with the variants of its
 * offer: those installed from a variant of the current definition, and those
 * whose hash no variant of the offer has, which a level does not read.
 */
export interface RollupVariantJoin {
  readonly joined: readonly JoinedRollupVariant[];
  readonly unjoined: readonly InstalledRollup[];
}

/**
 * A conjunct of a view table's predicate, with the structural key it is
 * compared by and the names it reads (`undefined` for text the dialect
 * cannot read).
 */
export interface TableConjunct {
  readonly node: QueryExpressionNode;
  readonly key: string;
  readonly names: ReadonlySet<string> | undefined;
}

/** Builds the offer of a rollup declaration (`DBResourceDriver.rollupOffer`). */
export type RollupOfferBuild = (resource: ResourceNode) => RollupOffer;

/**
 * An enabled rollup declaration reachable from a view table, and the
 * conjuncts of the predicate of the view table it binds to, with the host
 * route's values bound, over which its rollup stores rows.
 */
export class ReachableRollup {
  readonly resource: ResourceNode;
  readonly #build: RollupOfferBuild;
  /** See {@link sourceWhere}. */
  #sourceWhere: readonly TableConjunct[] | undefined;
  /** See {@link storedKeys}. */
  #storedKeys: ReadonlySet<string> | undefined;

  constructor(resource: ResourceNode, build: RollupOfferBuild) {
    this.resource = resource;
    this.#build = build;
  }

  /** The offer, which the resource node keeps (`ResourceNode.rollupOffer`). */
  get offer(): RollupOffer {
    return this.resource.rollupOffer(this.#build);
  }

  /** The conjuncts of the bound source table's predicate, read once. */
  get sourceWhere(): readonly TableConjunct[] {
    if (this.#sourceWhere === undefined) {
      const { table } = this.resource;
      this.#sourceWhere = tableConjuncts(conjunctsOf(table.table.where), table.table);
    }
    return this.#sourceWhere;
  }

  /**
   * The structural keys of the conjuncts every row the rollup stores holds:
   * those of {@link sourceWhere} and of the declaration's `where`.
   */
  get storedKeys(): ReadonlySet<string> {
    return (this.#storedKeys ??= new Set([
      ...this.sourceWhere.map(({ key }) => key),
      ...this.offer.where.map(({ node }) => NodeRead.of(node).structuralKey),
    ]));
  }

  markInterned(mark: InternedMark): void {
    mark.value(this.#sourceWhere);
  }
}

/**
 * A reachable rollup declaration with the installed rollups of one discovery
 * that its variants own. The join with the variants of the offer is built on
 * the first read ({@link variants}), which plans the offer.
 */
export class InstalledRollupDeclaration {
  readonly reachable: ReachableRollup;
  /** The installed rollups whose owner names a variant of the declaration, in discovery order. */
  readonly installed: readonly InstalledRollup[];
  /** See {@link variants}. */
  #variants: RollupVariantJoin | undefined;

  constructor(reachable: ReachableRollup, installed: readonly InstalledRollup[]) {
    this.reachable = reachable;
    this.installed = installed;
  }

  /**
   * The installed rollups joined with the accepted variants of the planned
   * offer by owner declaration and content hash, in discovery order.
   */
  get variants(): RollupVariantJoin {
    if (this.#variants === undefined) {
      const { variants } = this.reachable.offer.planned;
      const joined: JoinedRollupVariant[] = [];
      const unjoined: InstalledRollup[] = [];
      for (const installed of this.installed) {
        const variant = variants.find(
          (candidate): candidate is AcceptedRollupVariant =>
            'hash' in candidate &&
            candidate.name === installed.owner.declaration &&
            installed.hash.length > 0 &&
            candidate.hash.startsWith(installed.hash),
        );
        if (variant === undefined) {
          unjoined.push(installed);
        } else {
          joined.push({ installed, variant });
        }
      }
      this.#variants = { joined, unjoined };
    }
    return this.#variants;
  }
}

/** The rollups of one view table of a view instance; see {@link RollupTables}. */
export class RollupTable {
  readonly relation: ParameterizedViewRelationNode<ViewExpressionScalarNode>;
  /** The enabled rollup declarations reachable from {@link relation}. */
  readonly reachable: readonly ReachableRollup[];
  readonly #values: Readonly<Record<string, unknown>>;
  /** The discovery {@link declarations} were joined for; `null` before the first join. */
  #installed: InstalledResourcesNode | undefined | null = null;
  #declarations: readonly InstalledRollupDeclaration[] = NO_DECLARATIONS;
  /** See {@link where}. */
  #where: readonly TableConjunct[] | undefined;

  constructor(
    relation: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
    reachable: readonly ReachableRollup[],
    values: Readonly<Record<string, unknown>>,
  ) {
    this.relation = relation;
    this.reachable = reachable;
    this.#values = values;
  }

  /**
   * The reachable declarations with an installed rollup in `installed`, the
   * latest discovery of the table's physical table. A read under another
   * discovery joins again.
   */
  declarations(
    installed: InstalledResourcesNode | undefined,
  ): readonly InstalledRollupDeclaration[] {
    if (installed !== this.#installed) {
      this.#installed = installed;
      this.#declarations = joinDeclarations(this.reachable, installed);
    }
    return this.#declarations;
  }

  /**
   * The conjuncts of the table's predicate with its route predicates, each
   * keyed with the route's values of the view instance bound as literals, as
   * the predicate of a declaration's bound source table holds them.
   */
  get where(): readonly TableConjunct[] {
    if (this.#where === undefined) {
      const { relation } = this;
      const conjuncts = conjunctsOf(relation.scopedWhere);
      const bound = relation.withValues(this.#values);
      this.#where = conjuncts.map((node) => {
        const keyed = bound.bind(node);
        return {
          node,
          key: NodeRead.of(keyed).structuralKey,
          names: levelNames(node, relation.viewRelation.dialect.query.context),
        };
      });
    }
    return this.#where;
  }

  markInterned(mark: InternedMark): void {
    if (this.#installed !== null && this.#installed !== undefined) {
      mark.node(this.#installed);
    }
    for (const reachable of this.reachable) {
      reachable.markInterned(mark);
    }
    mark.value(this.#where);
  }
}

const NO_DECLARATIONS: readonly InstalledRollupDeclaration[] = [];
const NO_REACHABLE: readonly ReachableRollup[] = [];

/** The declarations of `reachable` that own an installed rollup of `installed`, in reachable order. */
function joinDeclarations(
  reachable: readonly ReachableRollup[],
  installed: InstalledResourcesNode | undefined,
): readonly InstalledRollupDeclaration[] {
  const rollups = installed?.body.rollups ?? [];
  if (rollups.length === 0) {
    return NO_DECLARATIONS;
  }
  const declarations: InstalledRollupDeclaration[] = [];
  for (const entry of reachable) {
    const prefix = `${entry.resource.ref}/`;
    const owned = rollups.filter((rollup) => rollup.owner.declaration.startsWith(prefix));
    if (owned.length > 0) {
      declarations.push(new InstalledRollupDeclaration(entry, owned));
    }
  }
  return declarations.length === 0 ? NO_DECLARATIONS : declarations;
}

/** The conjuncts `nodes` of a predicate of `table`, keyed as they are. */
function tableConjuncts(
  nodes: readonly QueryExpressionNode[],
  table: ParameterizedViewRelationNode,
): TableConjunct[] {
  const { context } = table.viewRelation.dialect.query;
  return nodes.map((node) => ({
    node,
    key: NodeRead.of(node).structuralKey,
    names: levelNames(node, context),
  }));
}

/**
 * The rollups that a view instance's levels can read for each of its view
 * tables: the enabled rollup declarations reachable from the table, and the
 * installed rollups of the table's latest discovery that their variants own.
 *
 * This is a cache. Its key is the view table alias, and each entry holds the
 * join of one discovery node of the table, which a read under another node
 * replaces. Its bound is the number of view tables of the instance's view.
 * The compiler's facts of one view instance (`ViewInstanceNode.engineFacts`)
 * own it, and disposing the instance releases it. The offers belong to the
 * declarations' resource nodes.
 *
 * A table that reaches no rollup declaration reads no discovery.
 */
export class RollupTables implements InternedHolder {
  readonly #tables = new Map<string, RollupTable>();
  readonly #build: RollupOfferBuild;
  readonly #values: Readonly<Record<string, unknown>>;

  /**
   * `build` builds the offer of a declaration; `values` are the route's values
   * of the view instance, which key the conjuncts of each table's predicate.
   */
  constructor(build: RollupOfferBuild, values: Readonly<Record<string, unknown>>) {
    this.#build = build;
    this.#values = values;
  }

  /**
   * The declarations reachable from the view table `name`, the relation
   * `table`, that own an installed rollup of the table's latest discovery,
   * with the table; `undefined` when none does. A table that reaches a rollup
   * declaration reads its discovery through `discovered`, which records the
   * discovery a compile read.
   */
  installed(
    name: string,
    table: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
    discovered: TableDiscovery,
  ): { table: RollupTable; declarations: readonly InstalledRollupDeclaration[] } | undefined {
    let entry = this.#tables.get(name);
    if (entry === undefined || entry.relation !== table) {
      entry = new RollupTable(table, this.#reachable(table), this.#values);
      this.#tables.set(name, entry);
    }
    if (entry.reachable.length === 0) {
      return undefined;
    }
    const declarations = entry.declarations(discovered(table.table));
    return declarations.length === 0 ? undefined : { table: entry, declarations };
  }

  /** The enabled rollup declarations reachable from `table`. */
  #reachable(
    table: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
  ): readonly ReachableRollup[] {
    const reachable = reachableBindings(table.viewRelation).filter(
      (resource) => resource.enabled && 'rollup' in resource.entry.resource,
    );
    return reachable.length === 0
      ? NO_REACHABLE
      : reachable.map((resource) => new ReachableRollup(resource, this.#counted));
  }

  readonly #counted: RollupOfferBuild = (resource) => {
    nodeAccounting?.engine?.recordRollupWork('offers');
    return this.#build(resource);
  };

  markInterned(mark: InternedMark): void {
    for (const table of this.#tables.values()) {
      table.markInterned(mark);
    }
  }
}

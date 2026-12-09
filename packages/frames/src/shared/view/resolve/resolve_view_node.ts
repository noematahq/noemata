import { escapePointerSegment } from '@noemata/cwd/json';
import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import type { NodeHost } from '@noemata/std/node_host.ts';
import { isQueryTableFunction } from '@noemata/sql/structured_query.ts';
import { tableExpressionTextKind } from '@noemata/sql/table_expression_text.ts';
import type { QueryExpressionNode, CachedQuery } from '@noemata/sql/query_node.ts';
import type { ViewTimeseriesExtend } from '@noemata/frames-schema/view/view_definition.ts';
import type {
  ViewLevelBody,
  ViewTableFrom,
  ViewTaggedQuery,
} from '@noemata/frames-schema/view/view_from.ts';
import { isViewMeasureNode } from '@noemata/frames-schema/view/measure/measure_node.ts';
import {
  ViewParameterizedTableDefinitionNode,
  ViewTimeseriesDefinitionNode,
  type ViewImportDefinitionNode,
  type ViewLocalRelationDefinitionNode,
} from '../../document/view_relation_definition_node.ts';
import type { ViewScalarsDefinitionNode } from '../../document/view_scalars_definition_node.ts';
import { entryNodes } from '../model/entry_checks.ts';
import { ViewNode } from '../model/view_node.ts';
import { viewScalarNode, type ViewScalarNode } from '../model/view_scalar_node.ts';
import {
  additionsEntry,
  boundEntry,
  createViewRelation,
  NO_RELATION_RESOURCES,
  type RelationResources,
  type ViewRelationNode,
  type ViewRelationEntry,
} from '../model/view_relation_node.ts';
import type { ViewDialect } from '../measure/view_dialect.ts';
import type { MergedDocument } from '../../document/merged_document.ts';
import {
  declaredTableLevel,
  NO_DECLARED_TABLES,
  type DeclaredTable,
  type DeclaredTables,
} from '../model/declared_table.ts';
import { withDeclaredTables } from './declared_table_from.ts';
import {
  viewFromJoinedTables,
  viewFromKeepsRootRows,
  viewFromRootTable,
  withAliasedViewFromRoot,
  withViewFromRoot,
} from './view_from.ts';
import { ViewResolutionError, type ViewResolutionErrorKind } from './view_resolution_error.ts';

/** A built import: the imported frame's view and the import's definition. */
interface ImportedView {
  frame: string;
  definition: ViewImportDefinitionNode;
  view: ViewNode;
}

/** A `tables` entry of the frame's own view, with its `from` resolved alias-first. */
interface LocalEntry {
  name: string;
  /** The alias or physical table `from` names; the alias itself when `from` is omitted. */
  from: string;
  entry: ViewRelationEntry;
  /**
   * The enabled `table` entry that `from`, or the root `from` of the entry's
   * query level, names. `null` for an entry that derives from another table
   * or reads an inline view, and for a name that no enabled `table` entry of
   * the frame declares.
   */
  declared: DeclaredTable | null;
}

/** The definitions of an absent `with`. Never mutated: merges copy into a new map. */
const NO_SCALARS: ReadonlyMap<string, ViewScalarNode> = new Map();

/**
 * Resolves the view of the frame an import names. A synchronous throw refuses
 * the import, such as one that closes an import cycle, and is located at the
 * importing document's import. A rejection is a failure of the imported view,
 * which the importer reports as a `failed_import`.
 */
export interface ViewImports {
  (name: string): Promise<ViewNode>;
}

/**
 * The enabled inline views the frame's resources files declare: the query
 * level each name stands for, by name.
 */
export type InlineViews = ReadonlyMap<string, ViewLevelBody>;

/** The inline views of a frame whose resources files declare none. */
export const NO_INLINE_VIEWS: InlineViews = new Map();

/** What a view reads from the resources files its frame hosts. */
export interface HostedResources {
  /** The enabled inline views, by name. */
  readonly inlineViews: InlineViews;
  /** The enabled `table` entries, by table name. */
  readonly tables: DeclaredTables;
  /** What each relation builds its resources from, by relation name. */
  readonly resources: ReadonlyMap<string, RelationResources>;
  /**
   * The paths the inline views and the resources were read from, with the
   * paths that a hosted file which failed to load requested. Such a file
   * gives no inline view and no resource until one of its paths changes.
   */
  readonly paths: readonly string[];
}

/** The hosted resources of a frame that hosts no resources file. */
export const NO_HOSTED_RESOURCES: HostedResources = {
  inlineViews: NO_INLINE_VIEWS,
  tables: NO_DECLARED_TABLES,
  resources: new Map(),
  paths: [],
};

/**
 * Builds the view authored by `document` from its entries and the resolved
 * views of its imports. Each imported table gets an import table authored by
 * `document`, with the imported table as its base. A table whose `from` names
 * one of the inline views of `hosted` reads that inline view's query level,
 * and each relation takes the resource sources `hosted` gives for its name.
 * `dialect` checks the SQL, and `settings` are the deployment settings of
 * the document's files. `host` is the node host that owns the view node. A
 * definition with a malformed value raises `malformed_definition`.
 */
export async function resolveViewNode(
  document: MergedDocument<'frame_definition'>,
  imports: ViewImports,
  dialect: ViewDialect,
  hosted: HostedResources,
  settings: DeploymentSettings | null,
  host: NodeHost,
): Promise<ViewNode> {
  const viewDefinition = document.definitionNode.view;
  const [malformed] = viewDefinition.malformed;
  if (malformed !== undefined) {
    throw new ViewResolutionError({ kind: 'malformed_definition', pointer: malformed }).at(
      malformed,
    );
  }
  const imported = await Promise.all(
    Array.from(viewDefinition.imports, async ([name, definition]): Promise<ImportedView> => {
      const pointer = importPointer(name);
      const resolving = atEntry(pointer, undefined, () => imports(name));
      let view: ViewNode;
      try {
        view = await resolving;
      } catch (error) {
        // The imported view's error is located in its own document; the
        // importer reports the import.
        if (ViewResolutionError.is(error)) {
          throw new ViewResolutionError(
            { kind: 'failed_import', frame: name, message: error.message },
            { cause: error },
          ).at(pointer);
        }
        throw error;
      }
      return { frame: name, definition, view };
    }),
  );
  return buildView(document, imported, dialect, hosted, settings, host);
}

function buildView(
  document: MergedDocument<'frame_definition'>,
  imports: readonly ImportedView[],
  dialect: ViewDialect,
  hosted: HostedResources,
  settings: DeploymentSettings | null,
  host: NodeHost,
): ViewNode {
  const { inlineViews, resources } = hosted;
  return atEntry('/view', undefined, () => {
    const taken = imports.flatMap((entry) =>
      importedTables(entry, document, dialect, resources).map((table) => ({
        table,
        pointer: importPointer(entry.frame),
      })),
    );
    assertUniqueNames([
      ...taken.map(({ table, pointer }) => ({ name: table.name, pointer })),
      ...Array.from(document.definitionNode.view.tables.keys(), (name) => ({
        name,
        pointer: tablePointer(name),
      })),
    ]);
    const imported = new Map(taken.map(({ table }) => [table.name, table]));
    const local = resolveLocalTables(document, imported, dialect, hosted);
    const tables = new Map<string, ViewRelationNode>();
    const parameterized = new Map<string, ViewRelationNode>();
    for (const table of [...local, ...imported.values()]) {
      (table.parameters.length === 0 ? tables : parameterized).set(table.name, table);
    }
    return new ViewNode(
      document,
      dialect,
      settings,
      hosted.paths,
      {
        imports: new Map(imports.map(({ frame, view }) => [frame, view])),
        inlineViews,
        relations: tables,
        parameterizedRelations: parameterized,
      },
      host,
    );
  });
}

/**
 * Checks that each name of a view comes from one entry (R7): an import or a
 * local `tables` entry, each with its JSON pointer. The second entry that
 * gives a name raises `duplicate_table` at that entry, even when both entries
 * reach the same declaration.
 */
function assertUniqueNames(entries: readonly { name: string; pointer: string }[]): void {
  const first = new Map<string, string>();
  for (const { name, pointer } of entries) {
    const earlier = first.get(name);
    if (earlier !== undefined) {
      throw new ViewResolutionError({
        kind: 'duplicate_table',
        table: name,
        paths: [earlier, pointer],
      }).at(pointer);
    }
    first.set(name, pointer);
  }
}

function importPointer(frame: string): string {
  return `/view/imports/${escapePointerSegment(frame)}`;
}

function tablePointer(name: string): string {
  return `/view/tables/${escapePointerSegment(name)}`;
}

/**
 * Runs `build` for the view entry at `pointer` in the document being
 * compiled. A resolution error it raises is located at the field or scalar
 * the error names when `entry` authored it, and otherwise at the entry.
 */
function atEntry<T>(pointer: string, entry: ViewRelationEntry | undefined, build: () => T): T {
  try {
    return build();
  } catch (error) {
    if (ViewResolutionError.is(error)) {
      const node = entry === undefined ? undefined : namedNode(entry, error.detail);
      const located = node === undefined ? undefined : authoredPointer(node);
      error.at(located ?? pointer);
    }
    throw error;
  }
}

/**
 * The pointer of an entry node in the document that authored the entry: an
 * authored node records its own, and a measure node its measure's.
 */
export function authoredPointer(node: QueryExpressionNode): string | undefined {
  if (node.kind === 'authored') {
    return node.body.pointer;
  }
  return isViewMeasureNode(node) ? node.body.measure.pointer : undefined;
}

/** The node of the field or scalar `detail` names, when `entry` authors it. */
function namedNode(
  entry: ViewRelationEntry,
  detail: ViewResolutionErrorKind,
): QueryExpressionNode | undefined {
  const fields =
    detail.kind === 'unparsed_sql'
      ? [detail.field]
      : 'name' in detail
        ? [`with.${detail.name}`, `params.${detail.name}`]
        : [];
  return entryNodes(entry).find(({ field }) => fields.includes(field))?.node;
}

/**
 * Creates an import table for each listed table, including when the import
 * adds nothing. A `tables` map entry creates a derivation under the importer's
 * name. An unknown or abstract listed table, or an entry that leaves a
 * parameter unbound, is an error.
 */
function importedTables(
  { frame, definition, view }: ImportedView,
  document: MergedDocument<'frame_definition'>,
  dialect: ViewDialect,
  resources: HostedResources['resources'],
): ViewRelationNode[] {
  const pointer = importPointer(frame);
  const { where, scalars, tables } = definition.body;
  const added = atEntry(pointer, undefined, () =>
    additionsEntry({
      where: where === undefined ? [] : [where],
      scalars: scalarNodes(scalars, dialect),
    }),
  );
  // An overlay entry may omit `tables`; the merged entry must state it.
  if (tables === undefined) {
    throw new ViewResolutionError({
      kind: 'malformed_definition',
      pointer: `${pointer}/tables`,
    }).at(`${pointer}/tables`);
  }
  const listed = 'list' in tables ? tables.list : [];
  const entries = 'map' in tables ? tables.map : [];
  listed.forEach((alias, index) => {
    const abstract = view.parameterizedRelations.get(alias);
    if (abstract !== undefined) {
      throw new ViewResolutionError({
        kind: 'abstract_table',
        table: alias,
        parameters: [...abstract.parameters],
      }).at(`${pointer}/tables/${index}`);
    }
    if (!view.relations.has(alias)) {
      throw new ViewResolutionError({ kind: 'unknown_imported_table', frame, table: alias }).at(
        `${pointer}/tables/${index}`,
      );
    }
  });
  const imported: ViewRelationNode[] = [];
  for (const table of view.relations.values()) {
    if (listed.includes(table.name)) {
      imported.push(
        atEntry(pointer, added, () =>
          createViewRelation(
            table.name,
            { import: { base: table } },
            added,
            document,
            dialect,
            resources.get(table.name) ?? NO_RELATION_RESOURCES,
          ),
        ),
      );
    }
  }
  for (const [name, entry] of entries) {
    const entryPointer = `${pointer}/tables/${escapePointerSegment(name)}`;
    const from = entry.from ?? name;
    const base = view.relations.get(from) ?? view.parameterizedRelations.get(from);
    if (base === undefined) {
      throw new ViewResolutionError({ kind: 'unknown_imported_table', frame, table: from }).at(
        entry.from === undefined ? entryPointer : `${entryPointer}/from`,
      );
    }
    // The derivation is the entry's binding; an import table under it holds
    // the import's additions, which come before the base's predicates.
    const taken =
      added.where.length === 0 && added.scalars.size === 0
        ? base
        : atEntry(pointer, added, () =>
            createViewRelation(
              base.name,
              { import: { base } },
              added,
              document,
              dialect,
              NO_RELATION_RESOURCES,
            ),
          );
    const binding = atEntry(entryPointer, undefined, () =>
      boundEntry(scalarNodes(entry.params, dialect), entry.disableAutoScope),
    );
    const bound = atEntry(entryPointer, binding, () =>
      createViewRelation(
        name,
        { derivation: { base: taken } },
        binding,
        document,
        dialect,
        resources.get(name) ?? NO_RELATION_RESOURCES,
      ),
    );
    if (bound.parameters.length > 0) {
      throw new ViewResolutionError({
        kind: 'abstract_table',
        table: name,
        parameters: [...bound.parameters],
      }).at(entryPointer);
    }
    imported.push(bound);
  }
  return imported;
}

/**
 * The frame's own tables, in declaration order. An entry whose `from` names a
 * sibling or an imported table is a derivation of that table. When an entry's
 * `from`, or the root `from` of its query level, names one of `inlineViews`,
 * the entry reads that inline view's query as a `query` level in that place.
 * Any other `from` names a physical table. When that name is one of the
 * declared tables of `hosted`, the entry is bound to the declaration: it
 * reads the declaration's physical table and has its columns. A join target,
 * a union arm, a nested level, or a level of an inline view's query that
 * names a declared table reads the level that selects the declared columns
 * (`withDeclaredTables`). A sibling is resolved before the entries that
 * derive from it; a cycle is an error.
 */
function resolveLocalTables(
  document: MergedDocument<'frame_definition'>,
  imported: ReadonlyMap<string, ViewRelationNode>,
  dialect: ViewDialect,
  { inlineViews, tables: declaredTables, resources }: HostedResources,
): ViewRelationNode[] {
  const { cached, view } = document.definitionNode;
  const { tables } = view;
  const isAlias = (name: string): boolean =>
    tables.has(name) || imported.has(name) || inlineViews.has(name) || declaredTables.has(name);
  const locals = new Map<string, LocalEntry>();
  for (const [name, definition] of tables) {
    locals.set(
      name,
      atEntry(tablePointer(name), undefined, () =>
        localEntry(name, definition, dialect, isAlias, cached),
      ),
    );
  }
  // `from === name` is the defaulted alias (`{ "otel_logs": {} }`), which reads
  // the physical relation, not itself. An entry bound to a declared table
  // reads that table.
  const derives = (local: LocalEntry): boolean =>
    local.declared === null &&
    local.from !== local.name &&
    (locals.has(local.from) || imported.has(local.from));
  // A join target or nested level that names a view alias is refused below,
  // so only the names that are no alias read a declared table there.
  const physicalTables: DeclaredTables =
    declaredTables.size === 0
      ? declaredTables
      : new Map([...declaredTables].filter(([name]) => !tables.has(name) && !imported.has(name)));
  for (const local of locals.values()) {
    const derived = derives(local);
    const authored = local.entry.relation;
    const relation =
      authored === undefined
        ? undefined
        : withDeclaredTables(authored, physicalTables, dialect.pendingTables);
    // A level's `from` names an inline view or a declared table only at its root.
    const rooted =
      !derived &&
      !local.entry.extendsShape &&
      (authored === undefined || viewFromRootTable(authored) === local.from);
    const query = rooted ? inlineViews.get(local.from) : undefined;
    if (query !== undefined) {
      // The tables of an inline view's query are physical tables. Keep the
      // table alias as the root name, as for a table function root.
      const inlined = withDeclaredTables({ query }, declaredTables, dialect.pendingTables);
      locals.set(local.name, {
        ...local,
        from: local.name,
        entry: {
          ...local.entry,
          relation: relation === undefined ? inlined : withViewFromRoot(relation, inlined),
        },
      });
      continue;
    }
    const declared = rooted ? (declaredTables.get(local.from) ?? null) : null;
    if (declared === null) {
      if (relation !== authored) {
        locals.set(local.name, { ...local, entry: { ...local.entry, relation } });
      }
      continue;
    }
    locals.set(local.name, {
      ...local,
      from: declared.table,
      declared,
      entry: {
        ...local.entry,
        // A root that names the entry's own alias is no name of `physicalTables`.
        relation:
          relation !== undefined && !physicalTables.has(local.from)
            ? withAliasedViewFromRoot(
                relation,
                declaredTableLevel(declared, dialect.pendingTables),
                declared.name,
              )
            : relation,
      },
    });
  }
  for (const local of locals.values()) {
    const { entry } = local;
    if (entry.extendsShape && !derives(local)) {
      throw new ViewResolutionError({
        kind: 'unknown_extend_target',
        alias: local.name,
        target: local.from,
      }).at(tablePointer(local.name));
    }
    const { relation } = entry;
    if (relation !== undefined) {
      atEntry(tablePointer(local.name), entry, () =>
        validateStructuredFrom(
          local,
          relation,
          derives(local),
          (target) => locals.has(target) || imported.has(target),
        ),
      );
    }
    if (entry.params.size > 0 && !derives(local)) {
      throw new ViewResolutionError({ kind: 'params_without_base', table: local.name }).at(
        tablePointer(local.name),
      );
    }
  }

  const resolved = new Map<string, ViewRelationNode>();
  // Aliases on the recursion stack — a re-entry is a cycle.
  const visiting = new Set<string>();
  function resolve(local: LocalEntry, path: string[]): ViewRelationNode {
    const done = resolved.get(local.name);
    if (done !== undefined) {
      return done;
    }
    if (visiting.has(local.name)) {
      throw new ViewResolutionError({
        kind: 'cyclic_derived_table',
        alias: local.name,
        path: [...path, local.name],
      }).at(tablePointer(local.name));
    }
    visiting.add(local.name);
    let table: ViewRelationNode;
    try {
      if (!derives(local)) {
        table = atEntry(tablePointer(local.name), local.entry, () =>
          createViewRelation(
            local.name,
            { declaration: { table: local.from, declared: local.declared } },
            local.entry,
            document,
            dialect,
            resources.get(local.name) ?? NO_RELATION_RESOURCES,
          ),
        );
      } else {
        const sibling = locals.get(local.from);
        const base =
          sibling !== undefined
            ? resolve(sibling, [...path, local.name])
            : imported.get(local.from)!;
        table = atEntry(tablePointer(local.name), local.entry, () =>
          createViewRelation(
            local.name,
            { derivation: { base } },
            local.entry,
            document,
            dialect,
            resources.get(local.name) ?? NO_RELATION_RESOURCES,
          ),
        );
      }
    } finally {
      visiting.delete(local.name);
    }
    resolved.set(local.name, table);
    return table;
  }
  return [...locals.values()].map((local) => resolve(local, []));
}

/** The entry of a `tables` definition node, with its `from` resolved. */
function localEntry(
  name: string,
  definition: ViewLocalRelationDefinitionNode,
  dialect: ViewDialect,
  isAlias: (name: string) => boolean,
  cached: CachedQuery,
): LocalEntry {
  const parameterized = definition instanceof ViewParameterizedTableDefinitionNode;
  const table = parameterized ? definition.body.table : definition;
  const source = table.body;
  const from = resolveFrom(source.from, name, dialect, isAlias, cached);
  return {
    name,
    from: from.table,
    declared: null,
    entry: {
      where: source.where === undefined ? [] : [source.where],
      scalars: scalarNodes(source.scalars, dialect),
      params: scalarNodes(source.params, dialect),
      parameters: (parameterized ? definition.body.parameters : undefined) ?? [],
      timestamp: source.timestamp,
      // Partial only under `{ extend }`, where the base fills in what the
      // entry doesn't restate.
      timeseries:
        table instanceof ViewTimeseriesDefinitionNode
          ? {
              ...(table.body.identity !== undefined ? { identity: table.body.identity } : {}),
              ...(table.body.accumulationStart !== undefined
                ? { accumulationStart: table.body.accumulationStart }
                : {}),
              ...(table.body.descriptive !== undefined
                ? { descriptive: table.body.descriptive }
                : {}),
            }
          : undefined,
      relation: from.relation,
      extendsShape: from.extendsShape,
      disableAutoScope: source.disableAutoScope === true,
    },
  };
}

/**
 * Rejects view aliases used as join targets or nested queries. A derived root
 * also cannot use SQL text or `select` or `group_by` before the root, because
 * those forms may remove columns required by inherited scalars.
 */
function validateStructuredFrom(
  local: LocalEntry,
  relation: ViewTaggedQuery,
  derives: boolean,
  isAlias: (name: string) => boolean,
): void {
  if (derives && !viewFromKeepsRootRows(relation)) {
    throw new ViewResolutionError({
      kind: 'alias_in_tagged_from',
      alias: local.name,
      target: local.from,
      position: 'root',
    });
  }
  for (const target of viewFromJoinedTables(relation)) {
    if (isAlias(target)) {
      throw new ViewResolutionError({
        kind: 'alias_in_tagged_from',
        alias: local.name,
        target,
        position: 'join',
      });
    }
  }
}

/**
 * Returns the scalar nodes of a `with` or `params` node in `dialect`.
 * Relations that use the map share its nodes. A malformed entry raises
 * `untagged_scalar`.
 */
function scalarNodes(
  scalars: ViewScalarsDefinitionNode | undefined,
  dialect: ViewDialect,
): ReadonlyMap<string, ViewScalarNode> {
  if (scalars === undefined) {
    return NO_SCALARS;
  }
  if (scalars.malformed.length > 0) {
    throw new ViewResolutionError({ kind: 'untagged_scalar', name: scalars.malformed[0]! });
  }
  const nodes = new Map<string, ViewScalarNode>();
  scalars.definitions.forEach((definition, name) => {
    nodes.set(name, viewScalarNode(definition, dialect.query));
  });
  return nodes;
}

/**
 * What an entry's `from` names, and whether it inherits the sample shape.
 *
 * A bare name resolves alias-first: text that `isAlias` accepts names that
 * alias, before the text is classified as SQL. An unmatched name is a
 * physical table.
 * `{ extend }` names an alias and fails when the alias cannot be resolved.
 * Table function calls, as text or `{ table_function }`, become
 * `{ query: { from } }` relations and use the view table alias. Tagged query
 * levels retain their relation; their root table name is used when present.
 * A table function root, a text level, and a root that names a `with` CTE of
 * the level have no root table name, so the alias is used.
 */
function resolveFrom(
  from: ViewTableFrom | ViewTimeseriesExtend | undefined,
  alias: string,
  dialect: ViewDialect,
  isAlias: (name: string) => boolean,
  cached: CachedQuery,
): { table: string; relation: ViewTaggedQuery | undefined; extendsShape: boolean } {
  if (from === undefined) {
    return { table: alias, relation: undefined, extendsShape: false };
  }
  if (typeof from !== 'string' && 'extend' in from) {
    return { table: from.extend, relation: undefined, extendsShape: true };
  }
  const isCall = (text: string): boolean =>
    !isAlias(text) && tableExpressionTextKind(text, dialect.query, cached) === 'call';
  if (isQueryTableFunction(from) || (typeof from === 'string' && isCall(from))) {
    return { table: alias, relation: { query: { from } }, extendsShape: false };
  }
  if (typeof from === 'string') {
    return { table: from, relation: undefined, extendsShape: false };
  }
  const root = viewFromRootTable(from);
  const table = root === undefined || isCall(root) ? alias : root;
  return { table, relation: from, extendsShape: false };
}

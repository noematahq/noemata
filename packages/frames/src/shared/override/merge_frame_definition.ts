import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { mergeThen } from '@noemata/frames-schema/workflows/workflow_then.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { mergeFrameSettings } from '@noemata/frames-schema/document/frame_settings.ts';
import type {
  PageDefinition,
  PageRoutes,
} from '@noemata/frames-schema/document/page_definition.ts';
import type { TemplatesFileDefinition } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import type {
  AuthoredWorkflowDefinition,
  WorkflowConfiguration,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import type {
  ResourceEntryDefinition,
  ResourceEntryOverride,
  ResourcesFileDefinition,
  ResourcesFileDefinitionOverride,
} from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { RESOURCE_ENTRY_KINDS } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type { TemplatesDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import type {
  ConnectorEntryDefinition,
  ConnectorEntryOverride,
  ConnectorsFileDefinition,
  ConnectorsFileDefinitionOverride,
} from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import {
  viewTableEntry,
  type ViewDefinition,
  type ViewImportDefinition,
  type ViewImportDefinitionOverride,
  type ViewPlainTable,
  type ViewTableDefinition,
  type ViewTableDefinitionOverride,
  type ViewTimeseriesTable,
} from '@noemata/frames-schema/view/view_definition.ts';
import type {
  FrameDefinitionOverride,
  PageDefinitionOverride,
  PageRoutesOverride,
  TemplatesDefinitionOverride,
  TemplatesFileDefinitionOverride,
  WorkflowsFileDefinitionOverride,
  WorkflowDefinitionOverride,
  ViewDefinitionOverride,
} from '@noemata/frames-schema/override/frame_definition_override.ts';
import { isStaleOverrideEntry } from './stale_override_entry.ts';

/** Applies field-specific merge rules to a base frame definition and its local override. */

/**
 * `{ ...base, ...override }` over two optional records: add new keys, replace
 * existing ones, keep the rest. Returns `undefined` only when neither side
 * contributes, so an empty override never materializes an empty container onto
 * the base.
 */
function mergeByKey<T>(
  base: Record<string, T> | undefined,
  override: Record<string, T> | undefined,
): Record<string, T> | undefined {
  if (base === undefined) {
    return override;
  }
  if (override === undefined) {
    return base;
  }
  return { ...base, ...override };
}

/**
 * A partial single-key fragment for object spreads, empty when `value` is
 * `undefined` — so a merge that produces no value for a key doesn't splat an
 * `undefined` onto the result (which JSON-serializes away, silently dropping
 * the base's value for that key).
 */
function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

/**
 * Merge two records entry-wise: keys only in the base survive, keys only in the
 * override are added, shared keys are merged by `mergeEntry`. The override
 * entry type coincides with the base entry type (the override schema reuses the
 * base entry `$ref`s), so an added key carries the whole entry.
 *
 * The result is defined whenever the base is (the required `view.tables` relies
 * on this to avoid a `?? base.tables` fallback that could never fire).
 */
function mergeRecordEntries<T, O = T>(
  base: Record<string, T>,
  override: Record<string, O> | undefined,
  mergeEntry: (baseEntry: T | undefined, overrideEntry: O) => T,
): Record<string, T>;
function mergeRecordEntries<T, O = T>(
  base: Record<string, T> | undefined,
  override: Record<string, O> | undefined,
  mergeEntry: (baseEntry: T | undefined, overrideEntry: O) => T,
): Record<string, T> | undefined;
function mergeRecordEntries<T, O = T>(
  base: Record<string, T> | undefined,
  override: Record<string, O> | undefined,
  mergeEntry: (baseEntry: T | undefined, overrideEntry: O) => T,
): Record<string, T> | undefined {
  if (override === undefined) {
    return base;
  }
  const result: Record<string, T> = { ...(base ?? {}) };
  for (const [key, overrideEntry] of Object.entries(override)) {
    result[key] = mergeEntry(result[key], overrideEntry);
  }
  return result;
}

/** Merges an overlay or import override entry onto a view table definition. */
function mergeViewTableEntry(
  base: ViewTableDefinition | undefined,
  override: ViewTableDefinitionOverride,
): ViewTableDefinition {
  // A table the base doesn't have: the overlay carries the whole entry, and the
  // merged document is what proves it complete. A base file merges before
  // schema validation, so its entry or the body of its entry may be a value
  // that is no object. The override shares nothing with such a value.
  if (!isPlainObject(base)) {
    return override as ViewTableDefinition;
  }
  if ('table' in base && 'table' in override && isPlainObject(base.table)) {
    return { table: mergeViewTableBody(base.table, override.table) };
  }
  if ('timeseries' in base && 'timeseries' in override && isPlainObject(base.timeseries)) {
    return { timeseries: mergeViewTableBody(base.timeseries, override.timeseries) };
  }
  if (
    'parameterized_table' in base &&
    'parameterized_table' in override &&
    isPlainObject(base.parameterized_table)
  ) {
    const { parameters, ...entry } = override.parameterized_table;
    const merged = mergeViewTableEntry(
      viewTableEntry(base),
      entry as ViewTableDefinitionOverride,
    ) as { table: ViewPlainTable } | { timeseries: ViewTimeseriesTable };
    return {
      parameterized_table: {
        parameters: parameters ?? base.parameterized_table.parameters,
        ...merged,
      },
    };
  }
  // A kind change is a re-declaration, not a refinement: an entry that changes
  // what its rows *are* shares no meaning with the old one, so the override
  // stands alone. Completeness is proved on the merged document.
  return override as ViewTableDefinition;
}

/**
 * Entry field-wise: every scalar field (`from`, `where`, `timestamp`,
 * `identity`, `disable_auto_scope`) replaces via the spread; `with` is a keyed
 * record and merges by key instead of being replaced wholesale.
 *
 * The override is looser than the entry by design — it may state `identity`
 * without `timestamp`, or retarget a `timeseries` at an alias to extend — so the
 * spread cannot be proved to land on a complete entry here. It doesn't have to:
 * the *merged document* is validated against `viewTableDefinitionSchema`, which
 * is the same reason `mergeViewTableEntry` hands back a base-less override whole.
 */
function mergeViewTableBody<T extends { with?: Record<string, unknown> }>(
  base: T,
  override: { with?: Record<string, unknown> },
): T {
  return { ...base, ...override, ...optional('with', mergeByKey(base.with, override.with)) } as T;
}

function mergeViewImportEntry(
  base: ViewImportDefinition | undefined,
  override: ViewImportDefinitionOverride,
): ViewImportDefinition {
  // An import the base doesn't have: the overlay carries the whole entry, and
  // the merged document is what proves it lists its tables. A base file merges
  // before schema validation, so its entry may be a value that is no object.
  // The override shares nothing with such a value.
  if (!isPlainObject(base)) {
    return override as ViewImportDefinition;
  }
  // Entry field-wise: `tables` and `where` replace via the spread; the keyed
  // record `with` merges by key.
  return {
    ...base,
    ...override,
    ...optional('with', mergeByKey(base.with, override.with)),
  };
}

/**
 * Merge a {@link ViewDefinitionOverride} onto a base {@link ViewDefinition}.
 * The result holds the base's object of each entry, field, and `with` value
 * that the override does not state. A merged document keeps the base's
 * definition node of each such value (`materializeViewDefinition`).
 *
 * A base file merges before schema validation, so it may state no `view` or a
 * `view` that is no object. The override then stands alone, and the schema
 * check of the merged document reports a view the override leaves incomplete.
 */
export function mergeViewDefinition(
  base: ViewDefinition,
  override: ViewDefinitionOverride,
): ViewDefinition {
  if (!isPlainObject(base)) {
    return override as ViewDefinition;
  }
  return {
    ...base,
    // `tables` is required on the base; the defined-base overload guarantees a
    // defined result, so the merge never drops it.
    tables: mergeRecordEntries(base.tables, override.tables, mergeViewTableEntry),
    ...optional(
      'imports',
      mergeRecordEntries(base.imports, override.imports, mergeViewImportEntry),
    ),
  };
}

/**
 * Merge a {@link TemplatesDefinitionOverride} onto a base {@link
 * TemplatesDefinition} (which may be absent). Folds each template kind by key;
 * each named template is replaced wholesale.
 */
function mergeTemplatesDefinition(
  base: TemplatesDefinition | undefined,
  override: TemplatesDefinitionOverride,
): TemplatesDefinition {
  return {
    ...optional('blocks', mergeByKey(base?.blocks, override.blocks)),
    ...optional('expressions', mergeByKey(base?.expressions, override.expressions)),
    ...optional('workflows', mergeByKey(base?.workflows, override.workflows)),
    ...optional('resources', mergeByKey(base?.resources, override.resources)),
    ...optional('connectors', mergeByKey(base?.connectors, override.connectors)),
  };
}

/** Merges workflow overrides by name, skipping stale entries for missing names. */
/** The configuration of `definition` without its `execute` or `use`. */
function workflowConfiguration(definition: AuthoredWorkflowDefinition): WorkflowConfiguration {
  const { execute, use, ...configuration } = definition as WorkflowConfiguration & {
    execute?: unknown;
    use?: unknown;
  };
  void execute;
  void use;
  return configuration;
}

function mergeWorkflowDefinitions(
  base: Record<string, AuthoredWorkflowDefinition> | undefined,
  override: Record<string, WorkflowDefinitionOverride>,
): Record<string, AuthoredWorkflowDefinition> {
  const workflows = { ...base };
  for (const [name, patch] of Object.entries(override)) {
    if (isStaleOverrideEntry(base, name, patch)) {
      continue;
    }
    const existing = workflows[name];
    if (existing === undefined) {
      workflows[name] = patch as AuthoredWorkflowDefinition;
      continue;
    }
    const program = Object.hasOwn(patch, 'use')
      ? { use: patch.use! }
      : Object.hasOwn(patch, 'execute')
        ? { execute: patch.execute! }
        : 'use' in existing
          ? { use: existing.use }
          : { execute: existing.execute };
    // Spread the existing entry first: fields the override cannot touch, such
    // as `description` and `guide`, stay, and the authored key order is kept.
    workflows[name] = {
      ...workflowConfiguration(existing),
      ...optional('then', mergeThen(existing.then, patch.then)),
      title: patch.title ?? existing.title,
      schedule: Object.hasOwn(patch, 'schedule') ? patch.schedule! : existing.schedule,
      ...optional('timeout', patch.timeout ?? existing.timeout),
      ...program,
      enabled: patch.enabled ?? existing.enabled,
      ...optional('version', patch.version ?? existing.version),
    };
  }
  return workflows;
}

/** Merge a {@link FrameDefinitionOverride} onto a base {@link FrameDefinition}. */
export function mergeFrameDefinition(
  base: FrameDefinition,
  override: FrameDefinitionOverride,
): FrameDefinition {
  return {
    ...base,
    // `where` and `inherit` replace base fields; route `params` remain.
    ...(override.scope
      ? {
          scope: {
            ...base.scope,
            ...optional('where', override.scope.where),
            ...optional('inherit', override.scope.inherit),
          },
        }
      : {}),
    ...(override.settings
      ? { settings: mergeFrameSettings([base.settings, override.settings]) }
      : {}),
    ...(override.view ? { view: mergeViewDefinition(base.view, override.view) } : {}),
  };
}

/**
 * Merge a {@link PageRoutesOverride} onto a base {@link PageRoutes}, folding
 * `children` by key: a named section replaces its base wholesale, and a key the
 * base lacks adds a route.
 *
 * `undefined` when neither side declares a section, so an overlay touching
 * `default` alone leaves the page with no `routes` rather than the empty
 * `children` map the schema rejects.
 */
function mergePageRoutes(
  base: PageRoutes | undefined,
  override: PageRoutesOverride,
): PageRoutes | undefined {
  const children = { ...base?.children, ...override.children };
  if (Object.keys(children).length === 0) {
    return undefined;
  }
  return { ...base, ...optional('default', override.default), children };
}

/** Merge a {@link PageDefinitionOverride} onto a base {@link PageDefinition}. */
export function mergePageDefinition(
  base: PageDefinition,
  override: PageDefinitionOverride,
): PageDefinition {
  const routes = override.routes ? mergePageRoutes(base.routes, override.routes) : undefined;
  return {
    ...base,
    ...optional('title', override.title),
    ...(routes ? { routes } : {}),
    ...(override.settings
      ? { settings: mergeFrameSettings([base.settings, override.settings]) }
      : {}),
    ...(override.templates
      ? { templates: mergeTemplatesDefinition(base.templates, override.templates) }
      : {}),
    // A page's `page` is never null; replace only when the override supplies it.
    ...(override.page !== undefined ? { page: override.page } : {}),
  };
}

/**
 * Merge a {@link WorkflowsFileDefinitionOverride} onto a base `*.workflows.json`
 * file: merge connection names and replace other present workflow fields.
 */
export function mergeWorkflowsFileDefinition(
  base: WorkflowsFileDefinition,
  override: WorkflowsFileDefinitionOverride,
): WorkflowsFileDefinition {
  if (override.workflows === undefined && override.templates === undefined) {
    return base;
  }
  return {
    ...base,
    ...(override.workflows
      ? { workflows: mergeWorkflowDefinitions(base.workflows, override.workflows) }
      : {}),
    ...(override.templates
      ? { templates: mergeTemplatesDefinition(base.templates, override.templates) }
      : {}),
  };
}

/**
 * Merge a {@link TemplatesFileDefinitionOverride} onto a base `*.templates.json`
 * file. Only the `templates` payload merges; the file wrapper is otherwise
 * inert.
 */
export function mergeTemplatesFileDefinition(
  base: TemplatesFileDefinition,
  override: TemplatesFileDefinitionOverride,
): TemplatesFileDefinition {
  return {
    ...base,
    ...(override.templates
      ? { templates: mergeTemplatesDefinition(base.templates, override.templates) }
      : {}),
  };
}

/**
 * Merges resource overrides by key. Same-kind entries merge field by field;
 * `use`, kind changes, and new keys replace or add whole entries. Stale entries
 * are skipped. Resource templates merge by key.
 */
export function mergeResourcesFileDefinition(
  base: ResourcesFileDefinition,
  override: ResourcesFileDefinitionOverride,
): ResourcesFileDefinition {
  const resources = { ...base.resources };
  for (const [key, patch] of Object.entries(override.resources ?? {})) {
    if (!isStaleOverrideEntry(base.resources, key, patch)) {
      resources[key] = mergeResourceEntry(resources[key], patch);
    }
  }
  return {
    ...base,
    resources,
    ...(override.templates
      ? { templates: mergeTemplatesDefinition(base.templates, override.templates) }
      : {}),
  };
}

function mergeResourceEntry(
  existing: ResourceEntryDefinition | undefined,
  patch: ResourceEntryOverride,
): ResourceEntryDefinition {
  const { enabled = existing?.enabled, ...resource } = patch;
  // A new key that lacks `enabled` or required fields stays incomplete, and the merged file fails validation.
  return { ...mergeResource(existing, resource), enabled } as ResourceEntryDefinition;
}

/** A resource entry read by kind; a kind the entry does not have is absent. */
type KindFields = { enabled?: ResourceEntryDefinition['enabled'] } & Partial<
  Record<(typeof RESOURCE_ENTRY_KINDS)[number], object>
>;

/** Returns the kind or `use` of the merged entry: the patch's, merged into a same-kind base, or the base's. */
function mergeResource(
  existing: ResourceEntryDefinition | undefined,
  patch: Omit<ResourceEntryOverride, 'enabled'>,
): object | undefined {
  if (patch.use !== undefined) {
    return { use: patch.use };
  }
  for (const kind of RESOURCE_ENTRY_KINDS) {
    const fields = patch[kind];
    if (fields !== undefined) {
      const base: KindFields = existing ?? {};
      return { [kind]: { ...base[kind], ...fields } };
    }
  }
  return existing;
}

/**
 * Merges connector overrides by key. Inline fields merge onto an inline entry;
 * `use` replaces the entry's definition, and a new key is taken whole. Stale
 * entries are skipped. Connector templates merge by key.
 */
export function mergeConnectorsFileDefinition(
  base: ConnectorsFileDefinition,
  override: ConnectorsFileDefinitionOverride,
): ConnectorsFileDefinition {
  const connectors = { ...base.connectors };
  for (const [key, patch] of Object.entries(override.connectors ?? {})) {
    if (!isStaleOverrideEntry(base.connectors, key, patch)) {
      connectors[key] = mergeConnectorEntry(connectors[key], patch);
    }
  }
  return {
    ...base,
    connectors,
    ...(override.templates
      ? { templates: mergeTemplatesDefinition(base.templates, override.templates) }
      : {}),
  };
}

function mergeConnectorEntry(
  existing: ConnectorEntryDefinition | undefined,
  patch: ConnectorEntryOverride,
): ConnectorEntryDefinition {
  const { enabled = existing?.enabled, use, ...fields } = patch;
  // A new key that lacks `enabled` or `execute` stays incomplete, and the merged file fails validation.
  if (use !== undefined) {
    return { use, enabled } as ConnectorEntryDefinition;
  }
  if (Object.keys(fields).length === 0) {
    return { ...existing, enabled } as ConnectorEntryDefinition;
  }
  const inline = existing !== undefined && !('use' in existing) ? existing : {};
  return { ...inline, ...fields, enabled } as ConnectorEntryDefinition;
}

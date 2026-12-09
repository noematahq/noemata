import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import {
  coalesceSchemaErrors,
  createValidatorFromSchema,
  ValidationError,
} from '@noemata/tinyschema';
import type { TableDeclaration, TableRetention } from '@noemata/db/resources/table_declaration.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type {
  ResourceEntryDefinition,
  ResourceKindEntry,
  ResourceUseInput,
  TableEntry,
} from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { TABLE_FIELD_SCHEMAS } from '@noemata/frames-schema/db/resources/table_declaration_schema.ts';
import {
  evaluatedKindEntrySchema,
  type EvaluatedKindEntry,
} from '@noemata/frames-schema/db/resources/resource_entry_fields.ts';
import { viewLevelBodySchema, type ViewLevelBody } from '@noemata/frames-schema/view/view_from.ts';
import type { InlineViewQuery } from '@noemata/frames-schema/db/resources/inline_view_query.ts';
import { TemplateParameterError } from '../../templates/template_parameter_error.ts';
import type { ContextDocument } from '../../templates/template_registry.ts';
import { boundUseParameters, usedTemplate } from '../../templates/used_template.ts';
import type { DocumentIssue } from '../../store/frame_store_errors.ts';
import type { MergedDocument } from '../../document/merged_document.ts';
import {
  resourceEntryParts,
  resourceKind,
  type ResolvedResourceEntry,
} from './declared_resources.ts';
import { evaluateResourceValue, type ResourceEvaluationScope } from './evaluate_resource_value.ts';
import { ParameterizedResourceDefinitionNode } from './parameterized_resource_definition_node.ts';
import type { ResourceDefinitionNode } from './resource_definition_node.ts';
import { UnsupportedResourceExpressionError } from './resource_expression_errors.ts';
import { resourceIssue } from './resource_issues.ts';
import type { ResolvedInlineView } from './inline_view.ts';
import type { ResolvedTableDeclaration } from './table_declaration.ts';

/** Resolved entries of a resources file, and an issue for each entry that does not resolve. */
export interface ResolvedResourceEntries {
  entries: ResolvedResourceEntry[];
  /**
   * The file's `inline_view` entries whose query evaluates, disabled ones
   * included, in file order.
   */
  inlineViews: ResolvedInlineView[];
  /** The file's `table` entries, disabled ones included, in file order. */
  tableDeclarations: ResolvedTableDeclaration[];
  issues: DocumentIssue[];
}

/** The files the expressions of an entry resolve against. */
type ResourceTemplateFiles = Omit<ResourceEvaluationScope, 'params'>;

/** The fields of a resolved entry that its definition and its template establish. */
type ResolvedDefinition = Omit<ResolvedResourceEntry, 'enabled'>;

/** The kind or `use` of an entry, resolved without `enabled`, or the issue of one that does not resolve. */
type ResolvedKind =
  | { entry: ResolvedDefinition }
  | { inline: Omit<ResolvedInlineView, 'enabled'> }
  | { declaration: Omit<ResolvedTableDeclaration, 'enabled'> }
  | { issue: DocumentIssue };

let kindEntryValidator: ReturnType<typeof createValidatorFromSchema> | null = null;
let inlineViewValidator: ReturnType<typeof createValidatorFromSchema> | null = null;
let retentionValidator: ReturnType<typeof createValidatorFromSchema> | null = null;

/**
 * Resolves each entry in `document`. A `use` reads its template from
 * `document` or `templates`. Resource expressions in definitions and in
 * `enabled` are evaluated with deployment settings. When `validate` is true,
 * checks used templates and evaluated entries against their schemas. Returns
 * inline views, table declarations, and issues for entries that fail to
 * resolve.
 */
export async function resolveResourceEntries(
  document: MergedDocument<'resources_file_definition'>,
  templates: readonly ContextDocument[],
  { validate, settings }: { validate: boolean; settings: DeploymentSettings | null },
): Promise<ResolvedResourceEntries> {
  const files: ResourceTemplateFiles = {
    document,
    templates,
    settings,
  };
  const resolved = await Promise.all(
    [...document.definitionNode.definitions.values()].map(
      async (
        node,
      ): Promise<
        | { entry: ResolvedResourceEntry }
        | { inline: ResolvedInlineView }
        | { declaration: ResolvedTableDeclaration }
        | { issues: DocumentIssue[] }
      > => {
        const [enabled, kind] = await Promise.all([
          evaluateEnabled(node, files),
          resolveKind(node, document, files, validate),
        ]);
        if ('issue' in enabled || 'issue' in kind) {
          return {
            issues: [enabled, kind].flatMap((result) => ('issue' in result ? [result.issue] : [])),
          };
        }
        if ('inline' in kind) {
          return { inline: { ...kind.inline, enabled: enabled.value } };
        }
        if ('declaration' in kind) {
          return { declaration: { ...kind.declaration, enabled: enabled.value } };
        }
        return { entry: { ...kind.entry, enabled: enabled.value } };
      },
    ),
  );
  return {
    entries: resolved.flatMap((result) => ('entry' in result ? [result.entry] : [])),
    inlineViews: resolved.flatMap((result) => ('inline' in result ? [result.inline] : [])),
    tableDeclarations: resolved.flatMap((result) =>
      'declaration' in result ? [result.declaration] : [],
    ),
    issues: resolved.flatMap((result) => ('issues' in result ? result.issues : [])),
  };
}

/**
 * Returns the entry's authored `enabled` boolean or evaluates its resource
 * expression. Returns an issue at `enabled` if evaluation fails or returns a
 * non-boolean value.
 */
async function evaluateEnabled(
  node: ResourceDefinitionNode<ResourceEntryDefinition>,
  files: ResourceTemplateFiles,
): Promise<{ value: boolean } | { issue: DocumentIssue }> {
  const { name: key, pointer, definition } = node.body;
  const { enabled } = definition;
  if (!isExpression(enabled)) {
    // The file's schema covers a literal `enabled`.
    return { value: enabled };
  }
  const at = `${pointer}/enabled`;
  const evaluated = await evaluatedField(enabled, { ...files, params: {} });
  if ('error' in evaluated) {
    return { issue: entryIssue(key, at, evaluated.error) };
  }
  if (typeof evaluated.value !== 'boolean') {
    return {
      issue: resourceIssue(
        'resource_template',
        key,
        at,
        `\`enabled\` evaluates to ${evaluatedText(evaluated.value)}; it must evaluate to \`true\` or \`false\`.`,
      ),
    };
  }
  return { value: evaluated.value };
}

/** Resolves the kind or `use` of the entry of `node`. */
async function resolveKind(
  node: ResourceDefinitionNode<ResourceEntryDefinition>,
  document: MergedDocument<'resources_file_definition'>,
  files: ResourceTemplateFiles,
  validate: boolean,
): Promise<ResolvedKind> {
  const { name: key, pointer, definition } = node.body;
  if ('inline_view' in definition) {
    const { name = key, query } = definition.inline_view;
    try {
      const evaluated = node.holdsExpression
        ? await evaluateInlineViewQuery(query, files, validate)
        : // Without an expression, the query is a view level.
          (query as ViewLevelBody);
      return { inline: { key, name, query: evaluated } };
    } catch (error) {
      return { issue: entryIssue(key, `${pointer}/inline_view/query`, error) };
    }
  }
  if ('table' in definition) {
    const at = `${pointer}/table`;
    const table = await evaluateTableEntry(key, at, definition.table, files);
    return 'issue' in table
      ? table
      : {
          declaration: {
            key,
            pointer: at,
            name: table.declaration.name ?? key,
            table: table.declaration,
            retentionEvaluated: isExpression(definition.table.retention),
          },
        };
  }
  try {
    return {
      entry:
        'use' in definition
          ? await resolveUse(node, usedAsync(definition.use), document, files, validate)
          : await resolveAuthored(node, definition, files, validate),
    };
  } catch (error) {
    return {
      issue: entryIssue(key, `${pointer}${'use' in definition ? '/use' : ''}`, error),
    };
  }
}

/**
 * Returns the `table` entry's fields with `managed` and `retention`
 * expressions evaluated. Returns an issue at a field if evaluation fails or
 * returns a value the field does not accept. A `retention` expression that
 * returns `null` declares no retention. `at` points to the entry's `table`
 * object.
 */
async function evaluateTableEntry(
  key: string,
  at: string,
  table: TableEntry,
  files: ResourceTemplateFiles,
): Promise<{ declaration: TableDeclaration } | { issue: DocumentIssue }> {
  const { managed: authoredManaged, retention: authoredRetention, ...literals } = table;
  const scope = { ...files, params: {} };
  const [managed, retention] = await Promise.all([
    evaluatedField(authoredManaged, scope),
    evaluatedField(authoredRetention, scope),
  ]);
  if ('error' in managed) {
    return { issue: entryIssue(key, `${at}/managed`, managed.error) };
  }
  if (typeof managed.value !== 'boolean') {
    return {
      issue: resourceIssue(
        'resource_template',
        key,
        `${at}/managed`,
        `\`managed\` evaluates to ${evaluatedText(managed.value)}; it must evaluate to \`true\` or \`false\`.`,
      ),
    };
  }
  if ('error' in retention) {
    return { issue: entryIssue(key, `${at}/retention`, retention.error) };
  }
  const declaration: TableDeclaration = { ...literals, managed: managed.value };
  if (!isExpression(authoredRetention)) {
    // A literal `retention` is the declared retention; the file's schema covers it.
    return authoredRetention === undefined
      ? { declaration }
      : { declaration: { ...declaration, retention: authoredRetention } };
  }
  if (retention.value === null) {
    return { declaration };
  }
  retentionValidator ??= createValidatorFromSchema(TABLE_FIELD_SCHEMAS.retention);
  const validation = retentionValidator.validate(retention.value);
  if (validation.errors.length > 0) {
    const reasons = coalesceSchemaErrors(validation.errors).map(({ pointer, message }) =>
      pointer === '' ? message : `${pointer}: ${message}`,
    );
    return {
      issue: resourceIssue(
        'resource_template',
        key,
        `${at}/retention`,
        `\`retention\` evaluates to ${evaluatedText(retention.value)}; it must evaluate to a retention such as \`{ "column": "Timestamp", "keep": "30d" }\`, or to \`null\`. ${reasons.join(' ')}`,
      ),
    };
  }
  // The validator accepted the evaluated value as a retention.
  return { declaration: { ...declaration, retention: retention.value as TableRetention } };
}

/** Evaluates `value` when it is a resource expression, and returns any other value as it is. */
async function evaluatedField(
  value: unknown,
  scope: ResourceEvaluationScope,
): Promise<{ value: unknown } | { error: unknown }> {
  if (!isExpression(value)) {
    return { value };
  }
  try {
    return { value: await evaluateResourceValue(value, scope) };
  } catch (error) {
    return { error };
  }
}

/** The JSON text of an evaluated value for an issue message. */
function evaluatedText(value: unknown): string {
  return JSON.stringify(value) ?? 'no value';
}

async function resolveAuthored(
  node: ResourceDefinitionNode<ResourceEntryDefinition>,
  definition: ResourceKindEntry,
  files: ResourceTemplateFiles,
  validate: boolean,
): Promise<ResolvedDefinition> {
  const { name: key, pointer } = node.body;
  return {
    key,
    pointer: `${pointer}/${resourceKind(definition)}`,
    authored: true,
    ...(node.parts ??
      resourceEntryParts(
        await evaluateKindEntry(kindEntry(definition), { ...files, params: {} }, validate),
      )),
  };
}

/** The resource of one kind in `definition`, without the other fields of its entry. */
function kindEntry(definition: ResourceKindEntry): ResourceKindEntry {
  if ('column' in definition) {
    return { column: definition.column };
  }
  if ('projection' in definition) {
    return { projection: definition.projection };
  }
  return { rollup: definition.rollup };
}

/** The `async` flag that a `use` sets, or `undefined` for a use that takes the template's. */
function usedAsync(use: ResourceUseInput): boolean | undefined {
  return typeof use === 'string' ? undefined : use.async;
}

async function resolveUse(
  node: ResourceDefinitionNode<ResourceEntryDefinition>,
  async: boolean | undefined,
  document: MergedDocument<'resources_file_definition'>,
  files: ResourceTemplateFiles,
  validate: boolean,
): Promise<ResolvedDefinition> {
  const { use, template, templates } = usedTemplate(node, document, files.templates, {
    validate,
  });
  const params = boundUseParameters(use, template);
  const body =
    template instanceof ParameterizedResourceDefinitionNode ? template.definition : template;
  const parts =
    body.parts ??
    resourceEntryParts(
      await evaluateKindEntry(
        body.definition,
        { ...files, document: { path: use.fileId, definition: { templates } }, params },
        validate,
      ),
    );
  return {
    key: node.name,
    pointer: `${node.pointer}/use`,
    authored: false,
    table: parts.table,
    async: async ?? parts.async,
    resource: parts.resource,
  };
}

/**
 * Evaluates the expressions of a resource entry that holds one and, with
 * `validate`, validates the result. An `index` expression of a `column` entry
 * that evaluates to `null` declares no index.
 */
async function evaluateKindEntry(
  entry: ResourceKindEntry,
  scope: ResourceEvaluationScope,
  validate: boolean,
): Promise<EvaluatedKindEntry> {
  const evaluated = withoutNullIndex(entry, await evaluateResourceValue(entry, scope));
  if (validate) {
    kindEntryValidator ??= createValidatorFromSchema(evaluatedKindEntrySchema);
    const validation = kindEntryValidator.validate(evaluated);
    if (validation.errors.length > 0) {
      throw new ValidationError(validation.errors);
    }
  }
  // A store without validation uses the evaluated entry as it is.
  return evaluated as EvaluatedKindEntry;
}

/**
 * Returns the evaluation of `entry` without `index` when `entry` is a
 * `column` entry whose `index` expression evaluates to `null`. A literal
 * `index` is left to the entry's schema, which accepts no `null`.
 */
function withoutNullIndex(entry: ResourceKindEntry, evaluated: unknown): unknown {
  if (!('column' in entry) || !isExpression(entry.column.index)) {
    return evaluated;
  }
  // Evaluation keeps the object that holds the entry's fields.
  const { column } = evaluated as { column: Record<string, unknown> };
  if (column.index !== null) {
    return evaluated;
  }
  const { index: _index, ...fields } = column;
  return { column: fields };
}

/**
 * Evaluates an inline view query that holds an expression and, with
 * `validate`, validates the result against the view level schema.
 */
async function evaluateInlineViewQuery(
  query: InlineViewQuery,
  files: ResourceTemplateFiles,
  validate: boolean,
): Promise<ViewLevelBody> {
  const evaluated = await evaluateResourceValue(query, { ...files, params: {} });
  if (validate) {
    inlineViewValidator ??= createValidatorFromSchema(viewLevelBodySchema);
    const validation = inlineViewValidator.validate(evaluated);
    if (validation.errors.length > 0) {
      throw new ValidationError(validation.errors);
    }
  }
  return evaluated as ViewLevelBody;
}

function entryIssue(key: string, pointer: string, error: unknown): DocumentIssue {
  if (
    TemplateParameterError.is(error) ||
    UnsupportedResourceExpressionError.is(error) ||
    error instanceof ValidationError
  ) {
    return resourceIssue('resource_template', key, pointer, error.message);
  }
  const message = error instanceof Error ? error.message : String(error);
  return resourceIssue(
    'resource_template',
    key,
    pointer,
    `Resource expressions could not be evaluated: ${message}`,
  );
}

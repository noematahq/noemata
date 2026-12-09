import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { TemplateDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import { entryNodes, type EntryNodeBuilder } from './entry_nodes.ts';

/** The `partial` envelope of a template with body `T`. */
export type TemplatePartial<T> = Extract<TemplateDefinition<T>, { partial: unknown }>['partial'];

/**
 * The merge that a document builds its nodes for. A document that parses its
 * own text passes `null` wherever a merge is accepted. The root value the
 * nodes are built from is then the merged value, which holds the base's object
 * for each entry and template that the overlay leaves unchanged.
 */
export interface NodeMerge<B> {
  /** The definition node of the base document, which holds the nodes the base built. */
  readonly base: B;
  /**
   * The value of the base document: the parsed value of a file, or the merged
   * value of an earlier merge.
   */
  readonly baseValue: unknown;
}

/**
 * Whether the entry of a section is an object, which its builder reads as the
 * authored definition `D`. A document parses before schema validation, so an
 * entry that is no object has no node.
 */
export function isAuthoredEntry<D extends object>(entry: unknown): entry is D {
  return isPlainObject(entry);
}

/** The node map of a document that built no node, such as a document whose root value is no object. */
export const NO_DEFINITION_NODES: ReadonlyMap<string, never> = new Map<string, never>();

/** The template sections whose templates have definition nodes. */
type TemplateNodeSection = 'resources' | 'connectors' | 'workflows';

const TEMPLATE_PATHS: Readonly<Record<TemplateNodeSection, readonly string[]>> = {
  resources: ['templates', 'resources'],
  connectors: ['templates', 'connectors'],
  workflows: ['templates', 'workflows'],
};

/**
 * Builds the definition node of each entry of the section at `path` of `root`,
 * the parsed or merged value of a document, in entry order. A section that is
 * no object has no node.
 *
 * `baseNodes` are the nodes that the base document of a merge built for the
 * section, and `baseRoot` is the base's value. A document that is built from
 * its own text passes `undefined` for both. See {@link entryNodes} for the
 * nodes a merge keeps.
 */
export function entryDefinitionNodes<N>(
  root: unknown,
  path: readonly string[],
  build: EntryNodeBuilder<N>,
  baseRoot: unknown,
  baseNodes: ReadonlyMap<string, N> | undefined,
): ReadonlyMap<string, N> {
  const entries = sectionAt(root, path);
  if (entries === undefined) {
    return new Map<string, N>();
  }
  const baseEntries = baseNodes === undefined ? undefined : sectionAt(baseRoot, path);
  return entryNodes(
    entries,
    `/${path.join('/')}`,
    build,
    baseNodes === undefined || baseEntries === undefined
      ? undefined
      : { value: baseEntries, node: baseNodes },
  );
}

/**
 * Builds the node of each template in the `templates` section `section` of
 * `root`: `build.definition` for the body of a `reference`, and
 * `build.parameterized` over the body's node for a `partial`. An envelope that
 * holds anything beside one `reference` or `partial` object fails the
 * template schema and has no node. A merge keeps the base's node of each
 * unchanged template.
 */
export function templateDefinitionNodes<T extends object, N, P>(
  root: unknown,
  section: TemplateNodeSection,
  build: {
    definition(name: string, pointer: string, body: T): N;
    parameterized(name: string, partial: TemplatePartial<T>, definition: N): P;
  },
  baseRoot: unknown,
  baseNodes: ReadonlyMap<string, N | P> | undefined,
): ReadonlyMap<string, N | P> {
  return entryDefinitionNodes<N | P>(
    root,
    TEMPLATE_PATHS[section],
    (name, pointer, template) => {
      if (!isAuthoredEntry<TemplateDefinition<T>>(template) || Object.keys(template).length !== 1) {
        return undefined;
      }
      if ('reference' in template) {
        return isPlainObject(template.reference)
          ? build.definition(name, `${pointer}/reference`, template.reference)
          : undefined;
      }
      const { partial } = template;
      return isPlainObject(partial) && isPlainObject(partial.template)
        ? build.parameterized(
            name,
            partial,
            build.definition(name, `${pointer}/partial/template`, partial.template),
          )
        : undefined;
    },
    baseRoot,
    baseNodes,
  );
}

/** The object at `path` of `root`, or `undefined` when a value on the path is no object. */
function sectionAt(root: unknown, path: readonly string[]): Record<string, unknown> | undefined {
  let value = root;
  for (const key of path) {
    if (!isPlainObject(value)) {
      return undefined;
    }
    value = value[key];
  }
  return isPlainObject(value) ? value : undefined;
}

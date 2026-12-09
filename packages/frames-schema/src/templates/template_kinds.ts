import type { TemplateKind, TemplatesDefinition } from './templates_definition.ts';

/**
 * Maps each kind to its `templates` section and ref segment, such as
 * `<path>#/expr/<name>`. The module imports no schema, so a reader of a
 * template ref loads none.
 */
export const TEMPLATE_KINDS: {
  readonly [K in TemplateKind]: { section: keyof TemplatesDefinition; segment: string };
} = {
  block: { section: 'blocks', segment: 'block' },
  expression: { section: 'expressions', segment: 'expr' },
  workflow: { section: 'workflows', segment: 'workflow' },
  resource: { section: 'resources', segment: 'resource' },
  connector: { section: 'connectors', segment: 'connector' },
};

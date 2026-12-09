import { ts } from '@noemata/tinyschema';

/** Defines JSON Schema documents used to validate authored files. */
export const blocksDocument = ts.document({ $id: 'blocks.json', draft: 'draft/2019-09' });

export const templatesDocument = ts.document({ $id: 'templates.json', draft: 'draft/2019-09' });

export const workflowsDocument = ts.document({ $id: 'workflows.json', draft: 'draft/2019-09' });

export const resourcesDocument = ts.document({ $id: 'resources.json', draft: 'draft/2019-09' });

export const connectorsDocument = ts.document({ $id: 'connectors.json', draft: 'draft/2019-09' });

export const framesDocument = ts.document({ $id: 'frame.json', draft: 'draft/2019-09' });

export const pagesDocument = ts.document({ $id: 'page.json', draft: 'draft/2019-09' });

export const frameOverridesDocument = ts.document({
  $id: 'frame.overrides.json',
  draft: 'draft/2019-09',
});

export const pageOverridesDocument = ts.document({
  $id: 'page.overrides.json',
  draft: 'draft/2019-09',
});

export const templatesOverridesDocument = ts.document({
  $id: 'templates.overrides.json',
  draft: 'draft/2019-09',
});

export const resourcesOverridesDocument = ts.document({
  $id: 'resources.overrides.json',
  draft: 'draft/2019-09',
});

export const workflowsOverridesDocument = ts.document({
  $id: 'workflows.overrides.json',
  draft: 'draft/2019-09',
});

export const connectorsOverridesDocument = ts.document({
  $id: 'connectors.overrides.json',
  draft: 'draft/2019-09',
});

/**
 * Pattern for a valid authored/declared node id (`@block/context` id,
 * panel/viz `id`). Must start with a letter or underscore and contain only
 * alphanumerics, underscores, or hyphens — so it can stand alone as a node
 * id without colliding with the engine's structural (`$`/positional) ids.
 *
 * Lives in this dependency-free module (rather than a schema file) so both
 * the block schemas and the runtime can share it without adding an import
 * edge that would perturb the schema modules' initialization order.
 */
export const NODE_ID_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;

export const secretsDocument = ts.document({ $id: 'secret.json', draft: 'draft/2019-09' });

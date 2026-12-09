import { block } from '@noemata/frames-schema/blocks/block.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  TemplateExpression,
  InvocationStep,
} from '@noemata/frames-schema/effects/template_expression.ts';
import type {
  TemplateDefinition,
  TemplatesDefinition,
} from '@noemata/frames-schema/templates/templates_definition.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { Registry } from '../blocks/runtime/registry.ts';
import type { SourceLocatableDocument } from '../document/source_document.ts';
import type { ContextKeyLike } from '../blocks/runtime/context/context_key.ts';
import { assertTemplateVisibility } from './template_visibility_error.ts';
import { templateRefFile } from './walk_use_refs.ts';

type TemplateValue =
  TemplateDefinition<Block> | TemplateDefinition<TemplateExpression | InvocationStep>;

/** Private helpers and their loaded libraries carried through the JSON catalog boundary. */
export interface TemplateScope {
  file_id: string;
  files: Record<string, Pick<TemplatesDefinition, 'blocks' | 'expressions'>>;
}

/**
 * Template values shared by file-scoped views of a render context.
 *
 * A registry holds the templates it is built with and has no method that adds
 * one afterwards: {@link TemplateRegistry.create}, {@link TemplateRegistry.from}
 * and {@link extend} each register into a registry they build. Renders can
 * therefore share one registry (`PageInstanceNode.templates`).
 */
export class TemplateRegistry {
  private readonly scopes: Map<string, TemplateRegistry>;

  readonly fileId: string;
  private readonly values: Registry<TemplateValue>;
  readonly addedDocuments: readonly ContextDocument[];

  constructor(
    fileId: string,
    values = new Registry<TemplateValue>(),
    addedDocuments: readonly ContextDocument[] = [],
    scopes = new Map<string, TemplateRegistry>(),
  ) {
    this.scopes = scopes;
    scopes.set(fileId, this);
    this.fileId = fileId;
    this.values = values;
    this.addedDocuments = addedDocuments;
  }

  static from(value: TemplateRegistry | TemplateScope): TemplateRegistry {
    if (value instanceof TemplateRegistry) {
      return value;
    }
    const registry = new TemplateRegistry(value.file_id);
    for (const [fileId, templates] of Object.entries(value.files)) {
      registry.register(templates, fileId);
    }
    return registry;
  }

  /**
   * The registry of the private templates of `root` and the templates of
   * `sources`, scoped to the file of `root`.
   */
  static create(root: TemplateRootDocument, sources: readonly ContextDocument[]): TemplateRegistry {
    const registry = new TemplateRegistry(root.path);
    registry.register(rootTemplates(root), root.path);
    for (const source of sources) {
      if (source.fileId !== root.path) {
        registry.register(source.templates, source.fileId);
      }
    }
    return registry;
  }

  /** Registers the templates of the file `fileId` while the registry is built. */
  private register(templates: TemplatesDefinition | undefined, fileId: string): void {
    if (!templates) {
      return;
    }
    for (const [name, template] of Object.entries(templates.blocks ?? {})) {
      this.values.registerValue(`${fileId}#/block/${name}`, template);
    }
    for (const [name, template] of Object.entries(templates.expressions ?? {})) {
      this.values.registerValue(`${fileId}#/expr/${name}`, template);
    }
  }

  private qualify(reference: string): string {
    const fileId = templateRefFile(reference);
    if (fileId !== null) {
      assertTemplateVisibility(fileId, this.fileId);
    }
    return reference.startsWith('#') ? this.fileId + reference : reference;
  }

  get(reference: string): TemplateValue | Promise<TemplateValue> {
    return this.values.get(this.qualify(reference));
  }

  has(reference: string): boolean {
    return this.values.has(this.qualify(reference));
  }

  types(): string[] {
    return this.values.types();
  }

  /** Resolve a template body in its declaring file, while parameters retain the caller's scope. */
  forFile(fileId: string): TemplateRegistry {
    if (fileId === this.fileId) {
      return this;
    }
    let scope = this.scopes.get(fileId);
    if (scope === undefined) {
      scope = new TemplateRegistry(fileId, this.values, this.addedDocuments, this.scopes);
    }
    return scope;
  }

  extend(sources: readonly ContextDocument[]): TemplateRegistry {
    const registry = new TemplateRegistry(this.fileId, new Registry(this.values), [
      ...sources,
      ...this.addedDocuments,
    ]);
    for (const source of sources) {
      registry.register(source.templates, source.fileId);
    }
    return registry;
  }
}

/**
 * A document contributing templates and source locations to a render or run.
 * Private templates remain accessible only from their declaring file.
 */
export interface ContextDocument {
  fileId: string;
  templates: TemplatesDefinition | undefined;
  /**
   * The document the templates were materialized from. Lets a node sourced
   * from this file resolve its `{ path, line }` against the originating
   * document (its fragment pointers live here, not in the host frame), so
   * inspect mode's "open in editor" jumps to the right file.
   */
  document: SourceLocatableDocument;
}

/** The document whose private templates are available to a render context. */
export interface TemplateRootDocument {
  path: string;
  definition: FrameDefinition | { templates?: TemplatesDefinition };
}

/** See {@link TemplateRegistry.create}. */
export function createTemplateRegistry(
  root: TemplateRootDocument,
  sources: readonly ContextDocument[] = [],
): TemplateRegistry {
  return TemplateRegistry.create(root, sources);
}

/** Templates declared by a root document; frames have none. */
export function rootTemplates(root: TemplateRootDocument): TemplatesDefinition | undefined {
  return 'templates' in root.definition ? root.definition.templates : undefined;
}

/** Adds loaded template libraries while preserving the caller's file scope. */
export function extendTemplateRegistry(
  parent: TemplateRegistry,
  sources: readonly ContextDocument[],
): TemplateRegistry {
  return parent.extend(sources);
}

/** Documents loaded lazily in this registry, nearest extension first. */
export function extendedTemplateDocuments(registry: TemplateRegistry): readonly ContextDocument[] {
  return registry.addedDocuments;
}

/** Wraps `body` in a `@block/context` whose template registry is `registry`. */
export function withTemplateRegistry(body: Block, registry: TemplateRegistry): Block {
  return block('@block/context', {
    extend: { [TEMPLATE_REGISTRY_KEY]: expr('@expr/literal', registry) },
    block: body,
  });
}

export function contextDocument(
  fileId: string,
  templates: TemplatesDefinition | undefined,
  document: SourceLocatableDocument,
): ContextDocument {
  return { fileId, templates, document };
}

/**
 * Context key for the template registry. A plain string key
 * (`'_templateRegistry'`) so `@block/frame` can inject the embedded
 * frame's registry via a `@block/context` extend map (as an
 * `@expr/literal`). Read by `@block/use` via `useContext`.
 */
export const TEMPLATE_REGISTRY_KEY = '_templateRegistry';
/** @alias */
export const TemplateRegistryContext: ContextKeyLike<TemplateRegistry | TemplateScope> =
  TEMPLATE_REGISTRY_KEY;

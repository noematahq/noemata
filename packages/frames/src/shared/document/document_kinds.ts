import type { CachedQuery } from '@noemata/sql/query_node.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import type {
  ConnectorsFileDefinition,
  ConnectorsFileDefinitionOverride,
} from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import type {
  ResourcesFileDefinition,
  ResourcesFileDefinitionOverride,
} from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type {
  FrameDefinitionOverride,
  PageDefinitionOverride,
  TemplatesFileDefinitionOverride,
  WorkflowsFileDefinitionOverride,
} from '@noemata/frames-schema/override/frame_definition_override.ts';
import type { TemplatesFileDefinition } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import type { ConnectorsFileDefinitionNode } from '../connectors/connectors_file_definition_node.ts';
import type { ResourcesFileDefinitionNode } from '../db/resources/resources_file_definition_node.ts';
import type { TemplatesFileDefinitionNode } from '../templates/templates_file_definition_node.ts';
import type { WorkflowsFileDefinitionNode } from '../workflows/workflows_file_definition_node.ts';
import type { AuthoredContext } from './authored_context.ts';
import { SourceDocument } from './source_document.ts';
import type { FrameDefinitionNode } from './frame_definition_node.ts';
import type { PageDefinitionNode } from './page_definition_node.ts';

/**
 * The authored types and the definition node class of each file kind whose
 * documents are `MergedDocument`s, by the `kind` of the definition node.
 */
export interface DocumentKinds {
  frame_definition: {
    definition: FrameDefinition;
    override: FrameDefinitionOverride;
    node: FrameDefinitionNode;
  };
  page_definition: {
    definition: PageDefinition;
    override: PageDefinitionOverride;
    node: PageDefinitionNode;
  };
  resources_file_definition: {
    definition: ResourcesFileDefinition;
    override: ResourcesFileDefinitionOverride;
    node: ResourcesFileDefinitionNode;
  };
  connectors_file_definition: {
    definition: ConnectorsFileDefinition;
    override: ConnectorsFileDefinitionOverride;
    node: ConnectorsFileDefinitionNode;
  };
  workflows_file_definition: {
    definition: WorkflowsFileDefinition;
    override: WorkflowsFileDefinitionOverride;
    node: WorkflowsFileDefinitionNode;
  };
  templates_file_definition: {
    definition: TemplatesFileDefinition;
    override: TemplatesFileDefinitionOverride;
    node: TemplatesFileDefinitionNode;
  };
}

/** The `kind` of the definition node of a file kind whose documents are `MergedDocument`s. */
export type DocumentKindName = keyof DocumentKinds;

/** One parsed file of the kind `K`: its value, its source locations, and the definition node it built. */
type KindSourceDocument<K extends DocumentKindName> = SourceDocument<
  DocumentKinds[K]['definition']
> & { readonly definitionNode: DocumentKinds[K]['node'] };

/** What a file kind supplies to parse and merge its documents. */
export interface DocumentKind<K extends DocumentKindName> {
  /** The `kind` of the definition node that a document of the file kind builds. */
  readonly kind: K;
  /** The context of the root value of a file of the kind, which an overlay of the kind shares. */
  readonly rootContext: AuthoredContext;
  /**
   * The key of the map of named entries, such as `resources`, or `null` for a
   * file kind without named entries. A document records the names that its
   * text declares more than once in that map.
   */
  readonly entriesKey: string | null;
  /**
   * A new, empty definition node of the kind, which a parse or a merge fills
   * and which builds with `cached`; see `DocumentDefinitionNode.cached`.
   */
  definitionNode(cached: CachedQuery): DocumentKinds[K]['node'];
  /**
   * Parses the text of the file at the workspace path `path`. The document
   * builds its query nodes with `cached`.
   */
  parse(text: string | Uint8Array, path: string, cached: CachedQuery): KindSourceDocument<K>;
}

/**
 * The file kind whose root value `rootContext` describes and whose documents
 * build the definition node that `definitionNode` creates. The kind parses
 * with a document class of its own, as an overlay kind does
 * (`overrideDocument`).
 */
export function documentKind<K extends DocumentKindName>({
  kind,
  rootContext,
  entriesKey,
  definitionNode,
}: Omit<DocumentKind<K>, 'parse'>): DocumentKind<K> {
  const entriesPointer = entriesKey === null ? null : `/${entriesKey}`;
  class KindDocument extends SourceDocument<DocumentKinds[K]['definition']> {
    declare readonly definitionNode: DocumentKinds[K]['node'];
    protected override readonly rootContext = rootContext;

    static parse(text: string | Uint8Array, path: string, cached: CachedQuery): KindDocument {
      return super.parseSource<DocumentKinds[K]['definition'], KindDocument>(
        text,
        cached,
        (document) => {
          document.path = path;
        },
      );
    }

    protected override createDefinitionNode(cached: CachedQuery): DocumentKinds[K]['node'] {
      return definitionNode(cached);
    }

    protected override tracksDuplicateKeys(pointer: string): boolean {
      return pointer === entriesPointer;
    }
  }
  return {
    kind,
    rootContext,
    entriesKey,
    definitionNode,
    parse: (text, path, cached) => KindDocument.parse(text, path, cached),
  };
}

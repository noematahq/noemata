import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { CachedQuery } from '@noemata/sql/query_node.ts';
import type { AuthoredWorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import {
  entryDefinitionNodes,
  isAuthoredEntry,
  NO_DEFINITION_NODES,
  type NodeMerge,
} from '../document/definition_nodes.ts';
import { DocumentDefinitionNode } from '../document/document_definition_node.ts';
import type { DocumentSchemaCheck } from '../document/document_schema_check.ts';
import {
  workflowTemplateNodes,
  type WorkflowTemplateNode,
} from './parameterized_workflow_definition_node.ts';
import { WorkflowDefinitionNode, type AuthoredWorkflowCheck } from './workflow_definition_node.ts';

/**
 * The definition node of a workflows file: the query definition nodes of its
 * fragments, the definition node of each workflow, and the node of each
 * workflow template the file declares.
 */
export class WorkflowsFileDefinitionNode extends DocumentDefinitionNode {
  /** The key of the map of named entries in a file of the kind. */
  static readonly entriesKey = 'workflows';

  #definitions: ReadonlyMap<string, WorkflowDefinitionNode<AuthoredWorkflowDefinition>> =
    NO_DEFINITION_NODES;
  #workflowTemplates: ReadonlyMap<string, WorkflowTemplateNode> = NO_DEFINITION_NODES;
  /**
   * A cache of the first schema check of the whole file that the validation
   * layer recorded. Key: none, the node holds the check of its one file
   * value. Bound: one check. Owner: this node.
   */
  #fileCheck: DocumentSchemaCheck | undefined;

  constructor(cached: CachedQuery) {
    super('workflows_file_definition', cached);
  }

  override markInterned(mark: InternedMark): void {
    super.markInterned(mark);
    mark.value(this.#definitions);
    mark.value(this.#workflowTemplates);
  }

  /** The definition node of each entry, by name. */
  get definitions(): ReadonlyMap<string, WorkflowDefinitionNode<AuthoredWorkflowDefinition>> {
    return this.#definitions;
  }

  /** The node of each workflow template the file declares, by name. */
  override get workflowTemplates(): ReadonlyMap<string, WorkflowTemplateNode> {
    return this.#workflowTemplates;
  }

  /** Records `check`, the schema check of the whole file. A later check does not replace it. */
  recordFileCheck(check: DocumentSchemaCheck): void {
    this.#fileCheck ??= check;
  }

  /**
   * The schema check of the definition of `entry`, one of {@link definitions}.
   * An entry of a file whose recorded check is valid is valid, and `check` does
   * not run for it. Any other entry is checked with `check` on the first read.
   * Reading an entry never starts a check of the whole file. The entry node
   * keeps the result.
   */
  entryCheck(
    entry: WorkflowDefinitionNode<AuthoredWorkflowDefinition>,
    check: (definition: unknown) => AuthoredWorkflowCheck,
  ): AuthoredWorkflowCheck {
    return entry.authoredCheck(this.#fileCheck?.schema === 'valid' ? validDefinition : check);
  }

  /**
   * A merge keeps the base's node of each unchanged entry and template. The
   * node of a changed entry reads the lowered detection of the base's node
   * when both hold the same `execute` value.
   */
  override defineEntries(
    root: unknown,
    merge: NodeMerge<WorkflowsFileDefinitionNode> | null,
  ): void {
    this.#definitions = entryDefinitionNodes(
      root,
      [WorkflowsFileDefinitionNode.entriesKey],
      (name, pointer, entry, inherited) =>
        isAuthoredEntry<AuthoredWorkflowDefinition>(entry)
          ? new WorkflowDefinitionNode(name, pointer, entry, inherited ?? null, this.cached)
          : undefined,
      merge?.baseValue,
      merge?.base.definitions,
    );
    this.#workflowTemplates = workflowTemplateNodes(root, merge, this.cached);
  }
}

/** The check of an entry of a file that passed its schema check. */
function validDefinition(definition: unknown): AuthoredWorkflowCheck {
  return { definition: definition as AuthoredWorkflowDefinition };
}

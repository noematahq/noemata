import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  TemplateExpression,
  InvocationStep,
} from '@noemata/frames-schema/effects/template_expression.ts';
import type {
  TemplateDefinition,
  TemplatesDefinition,
} from '@noemata/frames-schema/templates/templates_definition.ts';
import type { NormalizedWorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { FrameInstanceNode } from '../db/frame_runtime.ts';
import { rootTemplates as templatesOfRoot } from '../templates/template_registry.ts';
import { normalizeTemplateRef } from '../templates/template_ref.ts';
import { visitTemplateUses } from '../templates/walk_use_refs.ts';
import { withoutWorkflowBranches } from './workflow_branches.ts';

/** Referenced helper definitions keyed by their normalized registry references. */
export type WorkflowTemplateDependencies = Record<
  string,
  TemplateDefinition<Block> | TemplateDefinition<TemplateExpression | InvocationStep>
>;

/** Collect the helper bodies a run can reach from the template documents of its frame. */
export function workflowTemplateDependencies(
  execute: NormalizedWorkflowExecute,
  frame: Pick<FrameInstanceNode, 'document' | 'contextDocuments'>,
): WorkflowTemplateDependencies {
  const rootTemplates = templatesOfRoot(frame.document);
  const sources = new Map([
    [frame.document.path, rootTemplates],
    ...frame.contextDocuments.map(({ fileId, templates }) => [fileId, templates] as const),
  ]);
  return workflowTemplateDependenciesFromSources(
    withoutWorkflowBranches(execute),
    frame.document.path,
    sources,
  );
}

/** Collect reachable helper bodies from pinned sources without constructing a runtime. */
export function workflowTemplateDependenciesFromSources(
  execute: unknown,
  rootPath: string,
  sources: ReadonlyMap<string, TemplatesDefinition | undefined>,
): WorkflowTemplateDependencies {
  const definitions: WorkflowTemplateDependencies = {};
  const visited = new Set<string>();
  const pending: unknown[] = [execute];
  while (pending.length > 0) {
    const entry = pending.pop()!;
    visitTemplateUses(entry, (raw, kind, _site, lazy) => {
      // A workflow run cannot load a lazy use's file; materialization and the run report it.
      if (lazy) {
        return;
      }
      const ref = normalizeTemplateRef(raw.startsWith('#') ? rootPath + raw : raw, kind);
      if (visited.has(ref)) {
        return;
      }
      visited.add(ref);
      const marker = kind === 'block' ? '#/block/' : '#/expr/';
      const index = ref.indexOf(marker);
      if (index === -1) {
        return;
      }
      const fileId = ref.slice(0, index);
      const name = ref.slice(index + marker.length);
      const templates = sources.get(fileId);
      const definition =
        kind === 'block' ? templates?.blocks?.[name] : templates?.expressions?.[name];
      if (definition === undefined) {
        // Missing references are reported by execution's template registry.
        return;
      }
      definitions[ref] = definition;
      pending.push('reference' in definition ? definition.reference : definition.partial.template);
    });
  }
  return definitions;
}

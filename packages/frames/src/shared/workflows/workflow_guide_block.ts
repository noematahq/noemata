import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { WorkflowGuide } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { collectTemplateDependencies } from '../templates/collect_template_dependencies.ts';
import {
  TEMPLATE_REGISTRY_KEY,
  type ContextDocument,
  type TemplateScope,
} from '../templates/template_registry.ts';

/**
 * Returns the block for a workflow guide: `@block/md` at size `sm` for
 * Markdown, with the guide's `extend` when it has one, or `@block/use_lazy` for
 * `{ use }`. Guide refs were resolved against the defining file when the
 * workflow was parsed. Private helpers and their loaded libraries accompany
 * the block as a serializable scope.
 */
export function workflowGuideBlock(
  guide: WorkflowGuide,
  path: string,
  contextDocuments: readonly ContextDocument[],
): AbstractBlock {
  const block = guideContentBlock(guide);
  const sources = new Map(contextDocuments.map(({ fileId, templates }) => [fileId, templates]));
  const dependencies = collectTemplateDependencies(block, path, (fileId, name, kind) => {
    const templates = sources.get(fileId);
    return kind === 'block' ? templates?.blocks?.[name] : templates?.expressions?.[name];
  });
  const scope: TemplateScope = { file_id: path, files: {} };
  for (const [fileId, templates] of sources) {
    const blocks = Object.fromEntries(
      Object.entries(templates?.blocks ?? {}).filter(
        ([name]) => `${fileId}#/block/${name}` in dependencies,
      ),
    );
    const expressions = Object.fromEntries(
      Object.entries(templates?.expressions ?? {}).filter(
        ([name]) => `${fileId}#/expr/${name}` in dependencies,
      ),
    );
    const hasBlocks = Object.keys(blocks).length > 0;
    const hasExpressions = Object.keys(expressions).length > 0;
    if (hasBlocks || hasExpressions) {
      scope.files[fileId] = {
        ...(hasBlocks ? { blocks } : {}),
        ...(hasExpressions ? { expressions } : {}),
      };
    }
  }
  return {
    '@block/context': {
      extend: { [TEMPLATE_REGISTRY_KEY]: { '@expr/literal': scope } },
      block,
    },
  };
}

function guideContentBlock(guide: WorkflowGuide): AbstractBlock {
  if (typeof guide === 'string') {
    return { '@block/md': { text: guide, size: 'sm' } };
  }
  if ('use' in guide) {
    return { '@block/use_lazy': guide.use };
  }
  return { '@block/md': { text: guide.text, size: 'sm', extend: guide.extend } };
}

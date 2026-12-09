import { isPromise } from '@noemata/std/is_promise.ts';
import { isFileOfKind } from '@noemata/frames-store/file_kinds.ts';
import { collectTemplateDependencies } from '../../../templates/collect_template_dependencies.ts';
import type { TemplateRegistry } from '../../../templates/template_registry.ts';

/** Private helper definitions carried by a capture, keyed by qualified reference. */
export type NodeCaptureTemplates = ReturnType<typeof collectTemplateDependencies>;

/** Copy private helpers from the authored scope, including under a borrowed frame view. */
export function collectLocalTemplates(
  fragment: unknown,
  registry: TemplateRegistry | undefined,
): NodeCaptureTemplates {
  if (registry === undefined) {
    return {};
  }
  return structuredClone(
    collectTemplateDependencies(fragment, registry.fileId, (fileId, name, kind) => {
      if (isFileOfKind(fileId, 'templates')) {
        return undefined;
      }
      const ref = `${fileId}#/${kind === 'block' ? 'block' : 'expr'}/${name}`;
      const scope = registry.forFile(fileId);
      if (!scope.has(ref)) {
        return undefined;
      }
      const value = scope.get(ref);
      return isPromise(value) ? undefined : value;
    }),
  );
}

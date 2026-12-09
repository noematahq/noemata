import { compilePathPattern } from '@noemata/cwd/file_system';
import { NODE_ID_PATTERN } from '@noemata/frames-schema/schema_documents.ts';
import { WorkflowStatePathError } from './workflow_state_path_error.ts';

/**
 * Deployment-owned state beside the configured definition, independent of its
 * template source.
 */
export function workflowStateDirectory(ref: string): string {
  const { segments, name } = workflowLocation(ref);
  const filename = segments.pop()!;
  return [...segments, '.shared', 'workflows', filename, name].join('/');
}

function workflowLocation(ref: string): { segments: string[]; name: string } {
  const separator = ref.lastIndexOf('#');
  const path = ref.slice(0, separator);
  const name = ref.slice(separator + 1);
  const segments = path.split('/');
  if (
    separator < 1 ||
    !NODE_ID_PATTERN.test(name) ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..') ||
    path.includes('\\') ||
    [...path].some((char) => char.charCodeAt(0) < 32)
  ) {
    throw new WorkflowStatePathError(ref);
  }
  // State paths also become literal prefixes in checkpoint listings.
  try {
    if (!compilePathPattern(path).isLiteral) {
      throw new WorkflowStatePathError(ref);
    }
  } catch {
    throw new WorkflowStatePathError(ref);
  }
  return { segments, name };
}

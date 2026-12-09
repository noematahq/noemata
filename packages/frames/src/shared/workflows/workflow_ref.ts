import { parseEntryRef } from '../catalog/entry_ref.ts';

/** A workflow ref names one definition as `<workspace path>#<name>`; see `parseEntryRef`. */
export function workflowRef(path: string, name: string): string {
  return `${path}#${name}`;
}

/** The root of every installation's local workflow refs. */
const LOCAL_WORKFLOW_REF_ROOT = '@frames/.local/';

/** The ref of a workflow in a local file, scoped to this installation so its state is separate from another installation's. */
export function localWorkflowRef(ref: string, instanceId: string): string {
  return `${LOCAL_WORKFLOW_REF_ROOT}${instanceId}/${ref.slice('@frames/'.length)}`;
}

/** Whether a ref names a workflow in a local file of any installation. */
export function isLocalWorkflowRef(ref: string): boolean {
  return ref.startsWith(LOCAL_WORKFLOW_REF_ROOT);
}

/** The workspace path of the file a workflow ref names. */
export function workflowFilePath(ref: string): string {
  return parseEntryRef(ref)?.path ?? ref;
}

/** The workflow name a workflow ref names. */
export function workflowName(ref: string): string {
  return parseEntryRef(ref)?.name ?? '';
}

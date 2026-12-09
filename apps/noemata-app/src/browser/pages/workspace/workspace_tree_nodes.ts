import type { DraftStatusResponse } from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { InstalledPack } from '@noemata/frames-store/pack_manifest.ts';
import type { ChangeKind } from '../../components/file_change_list/change_kind.ts';
import type { InstalledPacks } from '../../workspace/use_installed_packs.ts';
import type { PublishIssue } from './publish_types.ts';

/** A folder or file in the workspace tree. `value` is the path, and `label` its last segment. */
export interface WorkspaceNode {
  value: string;
  label: string;
  /** The folder's entries, with folders before files and each group sorted by label. Absent for a file. */
  children?: WorkspaceNode[];
  /** The pack installed at the folder. Absent for a file and for a folder without a pack manifest. */
  pack?: InstalledPack;
}

/** What the tree shows beside a node. */
export interface WorkspaceNodeMarks {
  /** The draft's change to the file, or `null` for an unchanged file or a folder. */
  change: ChangeKind | null;
  /** Whether the draft and the deployment both changed the file. */
  conflict: boolean;
  /** Whether the node is a changed or conflicted file, or a folder containing one. */
  highlighted: boolean;
  /** Whether the file is a local file, which a publication leaves out. */
  local: boolean;
  errors: number;
  warnings: number;
}

const NO_MARKS: WorkspaceNodeMarks = {
  change: null,
  conflict: false,
  highlighted: false,
  local: false,
  errors: 0,
  warnings: 0,
};

/**
 * Builds the tree's root from the workspace's paths and the draft's changes.
 * Deleted files have no path in the workspace, so they come from the draft.
 * Each folder in `packs` carries its pack.
 */
export function workspaceTreeOf(
  paths: readonly string[],
  status: DraftStatusResponse | null,
  packs: InstalledPacks,
): WorkspaceNode {
  const all = new Set(paths);
  for (const entry of [...(status?.changes ?? []), ...(status?.conflicts ?? [])]) {
    all.add(entry.path);
  }
  const root: WorkspaceNode = { value: '', label: '', children: [] };
  for (const path of all) {
    const segments = path.split('/');
    let node = root;
    segments.forEach((segment, index) => {
      const value = segments.slice(0, index + 1).join('/');
      node.children ??= [];
      let child = node.children.find((candidate) => candidate.value === value);
      if (child === undefined) {
        const pack = packs.get(value);
        child =
          index === segments.length - 1
            ? { value, label: segment }
            : { value, label: segment, children: [], ...(pack === undefined ? {} : { pack }) };
        node.children.push(child);
      }
      node = child;
    });
  }
  sortChildren(root);
  return root;
}

function sortChildren(node: WorkspaceNode): void {
  if (node.children === undefined) {
    return;
  }
  node.children.sort((a, b) => {
    const folders = Number(b.children !== undefined) - Number(a.children !== undefined);
    return folders !== 0 ? folders : a.label.localeCompare(b.label);
  });
  for (const child of node.children) {
    sortChildren(child);
  }
}

/**
 * Returns marks for paths with a change, conflict, finding, or local file,
 * plus folders containing changed or conflicted files. Paths without entries
 * have no marks.
 */
export function workspaceMarksOf(
  status: DraftStatusResponse | null,
  issues: readonly PublishIssue[],
): ReadonlyMap<string, WorkspaceNodeMarks> {
  const marks = new Map<string, WorkspaceNodeMarks>();
  const markOf = (path: string): WorkspaceNodeMarks => {
    const existing = marks.get(path);
    if (existing !== undefined) {
      return existing;
    }
    const created = { ...NO_MARKS };
    marks.set(path, created);
    return created;
  };
  const highlight = (path: string) => {
    const segments = path.split('/');
    for (let index = 1; index <= segments.length; index++) {
      markOf(segments.slice(0, index).join('/')).highlighted = true;
    }
  };
  for (const change of status?.changes ?? []) {
    markOf(change.path).change = change.kind;
    highlight(change.path);
  }
  for (const conflict of status?.conflicts ?? []) {
    markOf(conflict.path).conflict = true;
    highlight(conflict.path);
  }
  for (const path of status?.local ?? []) {
    markOf(path).local = true;
  }
  for (const issue of issues) {
    const mark = markOf(issue.path);
    if (issue.severity === 'error') {
      mark.errors++;
    } else {
      mark.warnings++;
    }
  }
  return marks;
}

/** Returns the folders that contain a changed or conflicted file, for the tree to start open. */
export function highlightedFolders(
  root: WorkspaceNode,
  marks: ReadonlyMap<string, WorkspaceNodeMarks>,
): string[] {
  const folders: string[] = [];
  const visit = (node: WorkspaceNode) => {
    for (const child of node.children ?? []) {
      if (child.children !== undefined && marks.get(child.value)?.highlighted) {
        folders.push(child.value);
        visit(child);
      }
    }
  };
  visit(root);
  return folders;
}

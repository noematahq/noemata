import type { DeploymentChange } from '@noemata/cwd/deployment/plan';

/** The verb of a change, padded to one width: `add   `, `update`, or `delete`. */
export function describeChange(change: DeploymentChange): string {
  switch (change.kind) {
    case 'added':
      return 'add   ';
    case 'modified':
      return 'update';
    case 'deleted':
      return 'delete';
  }
}

/** Counts the changes by kind: `2 added, 1 updated`. */
export function describeChanges(changes: readonly DeploymentChange[]): string {
  const count = (kind: DeploymentChange['kind']) =>
    changes.filter((change) => change.kind === kind).length;
  const counted: [number, string][] = [
    [count('added'), 'added'],
    [count('modified'), 'updated'],
    [count('deleted'), 'deleted'],
  ];
  return counted
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`)
    .join(', ');
}

/** States that `count` local files are not published, without closing punctuation. */
export function describeLocalFiles(count: number): string {
  return `${count} local file(s) stay in the working directory and are not published`;
}

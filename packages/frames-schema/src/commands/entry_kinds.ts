import { isLocalPath } from '@noemata/cwd/file_store/local_path';

/** Entry kinds supported by the enable, disable, and create commands. */
export type EntryKind = 'workflow' | 'resource' | 'connector';

export interface EntryKindSpec {
  /** Key that holds the entries and their overrides, such as `workflows`. */
  key: string;
  /** File kind that holds the entries, such as `workflows` for `*.workflows.json`. */
  fileKind: string;
  /** Whether changes take effect on publish, including changes in local files. */
  publishes: boolean;
  /** The file suffix, for help text. */
  suffix: string;
  /** The files that define entries, for help text. */
  files: string;
}

export const ENTRY_KINDS: Record<EntryKind, EntryKindSpec> = {
  workflow: {
    key: 'workflows',
    fileKind: 'workflows',
    publishes: false,
    suffix: '.workflows.json',
    files: '`*.workflows.json` file',
  },
  resource: {
    key: 'resources',
    fileKind: 'resources',
    publishes: true,
    suffix: '.resources.json',
    files: '`*.resources.json` file',
  },
  connector: {
    key: 'connectors',
    fileKind: 'connectors',
    publishes: false,
    suffix: '.connectors.json',
    files: '`*.connectors.json` file',
  },
};

/** Returns `now` for local files of kinds that do not publish, and `on_publish` otherwise. */
export function appliesOf(kind: EntryKind, path: string): 'now' | 'on_publish' {
  return ENTRY_KINDS[kind].publishes || !isLocalPath(path) ? 'on_publish' : 'now';
}

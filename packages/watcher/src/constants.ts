export const FILE_INCLUDE_EVENT = 'watch:include';
export const INIT_HOOKS_INSTALLED = 'init_hooks_installed';

export type WatchAddMessage = { type: typeof FILE_INCLUDE_EVENT; file: string };

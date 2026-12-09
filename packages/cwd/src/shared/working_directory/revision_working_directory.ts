import type { File } from '../file_system/file.ts';

export type RevisionReadResult = { file: File } | { error: Error };

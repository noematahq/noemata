import type { NonEmpty } from '@noemata/std-types/non_empty.ts';

export const REPO_NAMESPACE = 'repository';
export const SHARED_NAMESPACE = 'shared';

export type FileStoreUserNamespace = `~${string}`;

export type FileStoreNamespace =
  typeof REPO_NAMESPACE | typeof SHARED_NAMESPACE | FileStoreUserNamespace;

/**
 * Filter and priority ordering. `null` matches any namespace, with no
 * ordering implied. A single value or non-empty tuple narrows to those
 * namespaces (`IN (...)`); within a tuple, earlier entries outrank later
 * ones in result ranking. Empty tuples are a type error.
 */
export type FileStoreNamespaceFilter = FileStoreNamespace | NonEmpty<FileStoreNamespace> | null;

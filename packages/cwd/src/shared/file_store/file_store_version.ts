import type { NonEmpty } from '@noemata/std-types/non_empty.ts';

// these files are expected to be mutable, so should not be cached.
// previous versions should be lifecycled away
export const VERSION_MUTABLE = '0';

/**
 * The version of the rows in a user namespace that record the bases of the
 * user's draft (see `DraftLayer`). A row refers to the published contents that
 * a draft path started from. A soft-deleted row records that the deployment
 * did not have the path.
 */
export const VERSION_DRAFT_BASE = 'draft-base';

// these files are expected to be immutable AND unique across namespaces,
// so they can be cached by file path by the FileStoreClient implementation
type FileStoreVersionImmutable = '-1';
type FileStoreVersionMutable = typeof VERSION_MUTABLE;
export type FileStoreVersion = FileStoreVersionMutable | FileStoreVersionImmutable | string;

/**
 * Pure filter, no ranking. `null` matches any version. A single value or
 * non-empty tuple narrows to those versions (`IN (...)`). Empty tuples are
 * a type error.
 */
export type FileStoreVersionFilter = FileStoreVersion | NonEmpty<FileStoreVersion> | null;

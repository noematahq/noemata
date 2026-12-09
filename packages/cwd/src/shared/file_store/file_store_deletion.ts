// When the user is planning on deleting a file from the repository,
// these need to be visible as "overlay deletes" (or soft deletes).
// These are different from hard deletes. When the user commits
// their changes, their files are hard deletes from the working
// directory. git does this by checking files on disk, but the only
// way for the file store version to emulate this, is to copy all
// files from the repo to the user's working directory, in order to
// understand that if a file is deleted, it should be removed from the
// repo in the next commit as well. We don't want that, so we need
// soft deletes as an additional overlay. Unless soft deletes are
// explicitly requested, the database treats them as hard deletes -
// read, exists etc will fail.
export type FileStoreDeletionNone = 0;
export type FileStoreDeletionSoft = 1;
export type FileStoreDeletionHard = 2;

export type FileStoreDeletion =
  FileStoreDeletionNone | FileStoreDeletionSoft | FileStoreDeletionHard;

export const NOT_DELETED: FileStoreDeletionNone = 0;
export const SOFT_DELETED: FileStoreDeletionSoft = 1;
export const HARD_DELETED: FileStoreDeletionHard = 2;

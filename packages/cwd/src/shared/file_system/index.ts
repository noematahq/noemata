export { throwBulkErrors } from './bulk_errors.ts';
export {
  FileDeletedError,
  FileNotFoundError,
  PathOutsideWorkingDirectoryError,
  UnservedPathError,
  SymbolicLinkPathError,
  StaleContentError,
  FileContentsKindError,
} from './file_errors.ts';
export { hashFileContents, withHash } from './file_hash.ts';
export {
  assertSupportedPathPattern,
  compilePathPattern,
  createPathMatcher,
  splitPatternList,
} from './path_pattern.ts';
export type { CompiledPathPattern } from './path_pattern.ts';
export { PathPatternError } from './path_pattern_errors.ts';

export type { File, FileEntry, FileRead } from './file.ts';
export type { FileContents } from './file_contents.ts';
export { assertContentsKind, contentKindForPath, textContents } from './file_contents.ts';
export type {
  Condition,
  FileBulkOperationResult,
  FileBulkOperationResultSuccess,
  FileDeleteOptions,
  FileDeleteResult,
  FileEntryOptions,
  FileEntryResult,
  FileExistsOptions,
  FileExistsResult,
  FileFindOptions,
  FileFindResult,
  FileOperation,
  FileReadOptions,
  FileReadResult,
  FileSearchOptions,
  FileSearchResult,
  FileWriteOptions,
  FileWriteResult,
} from './file_operation.ts';

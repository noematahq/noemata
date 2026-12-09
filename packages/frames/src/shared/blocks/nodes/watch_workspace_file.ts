import { catchError, defer, filter, type Observable, startWith, switchMap, throwError } from 'rxjs';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import type { FileContents } from '@noemata/cwd/file_system';
import { isWorkspaceAbsolutePath } from '@noemata/frames-store/resolve_workspace_path.ts';
import type { FrameResolver } from '../../db/frame_resolver.ts';
import { LocalDependencyError } from '../../store/local_dependency_errors.ts';
import { describeRootFrame, type RootFrame } from '../runtime/db_runtime_context.ts';

/** Workspace resolver and render root used to read a workspace file. */
export interface WorkspaceFileSource {
  /** The frame resolver, or `undefined` when the engine has none. */
  frameResolver: FrameResolver | undefined;
  /** Root frame, or `undefined` when the block or expression renders outside a frame. */
  rootFrame: RootFrame | undefined;
}

/** Creates the caller's error for a workspace file that cannot be read. */
export type WorkspaceFileError = (message: string, options?: ErrorOptions) => Error;

/**
 * Reads a workspace file again when the resolver reports a content change to
 * that file. Completes after the first read when the resolver never reports
 * changes. Throws immediately when the resolver cannot read files, the path is
 * outside the workspace, or a shared render root references a local file. A
 * failed read errors the observable with the error returned by `toError`.
 */
export function watchWorkspaceFile(
  source: WorkspaceFileSource,
  file: string,
  toError: WorkspaceFileError,
): Observable<FileContents> {
  const { frameResolver: resolver, rootFrame } = source;
  // A `PageRenderHost` implements `readFile` as a method of its class.
  const readFile = resolver?.readFile?.bind(resolver);
  if (resolver === undefined || readFile === undefined) {
    throw toError('requires a store-backed frame resolver to read workspace files');
  }
  if (!isWorkspaceAbsolutePath(file)) {
    throw toError(
      `file "${file}" is not a workspace path; an authored path must stay inside the workspace, and a path computed by an expression must start with "@"`,
    );
  }
  if (rootFrame !== undefined && !rootFrame.local && isLocalPath(file)) {
    throw toError(`cannot read file "${file}"`, {
      cause: new LocalDependencyError(file, describeRootFrame(rootFrame)),
    });
  }
  const read$ = defer(() => readFile(file)).pipe(
    catchError((cause) => throwError(() => toError(`cannot read file "${file}"`, { cause }))),
  );
  return resolver.fileChanges$.pipe(
    filter((paths) => paths.has(file)),
    startWith(undefined),
    switchMap(() => read$),
  );
}

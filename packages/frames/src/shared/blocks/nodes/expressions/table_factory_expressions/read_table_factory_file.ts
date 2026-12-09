import { combineLatest, defer, map, of, switchMap, type Observable } from 'rxjs';
import type { FileContents } from '@noemata/cwd/file_system';
import type { Table } from '@noemata/table/table.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import { FrameResolverContext, RootFrameContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionInstanceClass } from '../../../runtime/expressions/expression_instance.ts';
import { watchWorkspaceFile, type WorkspaceFileSource } from '../../watch_workspace_file.ts';
import { pipedExpression } from '../piped_expression.ts';
import { TableFactoryExpressionFileError } from './table_factory_expression_errors.ts';

/** The workspace files the table-factory expressions read: `@expr/from_arrow`, `@expr/from_csv`, and `@expr/from_json`. */
export const TABLE_FACTORY_FILE_PATTERNS = [
  '@frames/**/*.arrow',
  '@frames/**/*.csv',
  '@frames/**/*.json',
];

/**
 * The file resolver and root frame of `context`, read at subscribe time.
 * Errors with `ContextKeyNotFoundError` when `context` does not declare a
 * frame resolver.
 */
function tableFactoryFileSource$(context: ReadableContext): Observable<WorkspaceFileSource> {
  const frameResolver$ = defer(() => context.value$(FrameResolverContext));
  const rootFrame$ = context.has(RootFrameContext)
    ? defer(() => context.value$(RootFrameContext))
    : of(undefined);
  return combineLatest([frameResolver$, rootFrame$]).pipe(
    map(([frameResolver, rootFrame]) => ({ frameResolver, rootFrame })),
  );
}

/**
 * Returns an instance class for a table factory that reads a workspace file.
 * The input is evaluated in a slot, and each value is passed to `read` with
 * the file source of the compile context. The output emits nothing until the
 * context provides a frame resolver.
 */
export function tableFactoryFileExpression<TInput>(
  read: (source: WorkspaceFileSource, value: TInput) => Observable<Table>,
): ExpressionInstanceClass<TInput, Table> {
  return pipedExpression({
    read: (input: TInput) => ({ from: input, props: null }),
    operator: (env) => (pairs$) =>
      combineLatest([tableFactoryFileSource$(env.context), pairs$]).pipe(
        switchMap(([source, [, value]]) => read(source, value as TInput)),
      ),
  });
}

/**
 * Reads a workspace file, and reads it again each time its contents change.
 * Rejects paths outside the workspace and local files under a shared render
 * root.
 */
export function readTableFactoryFile(
  source: WorkspaceFileSource,
  expressionName: string,
  file: string,
): Observable<FileContents> {
  return watchWorkspaceFile(
    source,
    file,
    (message, options) => new TableFactoryExpressionFileError(expressionName, message, options),
  );
}

/**
 * Reads a workspace file as text. Rejects binary files.
 */
export function readTableFactoryText(
  source: WorkspaceFileSource,
  expressionName: string,
  file: string,
): Observable<string> {
  return readTableFactoryFile(source, expressionName, file).pipe(
    map((contents) => {
      if (!('string' in contents)) {
        throw new TableFactoryExpressionFileError(
          expressionName,
          `file "${file}" is binary; ${expressionName} input must use a text extension`,
        );
      }
      return contents.string;
    }),
  );
}

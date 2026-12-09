import { catchError, from, map, of, switchMap } from 'rxjs';
import { FRAMES_DIR, pathToFileId } from '@noemata/frames-store/get_frame_paths.ts';
import { useOptionalTemplateRegistry } from '../../../../templates/use_template_registry.ts';
import type { TemplateFilesResolution } from '../../../../db/frame_resolver.ts';
import {
  createTemplateRegistry,
  extendTemplateRegistry,
  type TemplateRegistry,
} from '../../../../templates/template_registry.ts';
import type { ContextKeyLike } from '../../../runtime/context/context_key.ts';
import { FrameResolverContext, FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';

/**
 * Context key for the workspace path of the notebook rendered by `@block/md`,
 * e.g. `@frames/services/notes.md`. A plain string key so the host that reads
 * the file can set it with a `@block/context` extend map. Unset for Markdown
 * that is not a notebook under `@frames/`: a `@block/md` in a page, or a
 * notebook in the notebook panel.
 */
export const NOTEBOOK_PATH_KEY = '_notebookPath';
/** @alias */
export const NotebookPathContext: ContextKeyLike<string> = NOTEBOOK_PATH_KEY;

type ResolveOutcome = { resolution: TemplateFilesResolution | null } | { error: unknown };

/** How the cells of one `@block/md` resolve what they reference. */
export interface NotebookCellScope {
  /**
   * The file whose directory the cells' relative template refs, file paths, and
   * frame ids resolve against: the notebook, or the frame or page document a
   * `@block/md` without a notebook renders in. `null` when neither is a file
   * under `@frames/`, as for a notebook in the notebook panel; relative
   * references are then left as authored.
   */
  path: string | null;
  /**
   * The templates from the rendered frame and the files referenced by the
   * saved notebook's cells. `null` when the notebook adds no template files,
   * so cells use the registry already in scope.
   */
  templateRegistry: TemplateRegistry | null;
}

/**
 * Returns the path and template registry used to reduce `@block/md` cells.
 * Uses `file` as the cell scope path when `@block/md` reads a Markdown file.
 * Uses the notebook path from context when `file` is `null`.
 * Suspends while notebook templates load and reloads them when the notebook
 * or a referenced template file changes.
 */
export function useNotebookCellScope(file: string | null): NotebookCellScope {
  const [contextPath, runtime, resolver] = useAsyncValue([
    useOptionalContext(NotebookPathContext),
    useOptionalContext(FrameRuntimeContext),
    useOptionalContext(FrameResolverContext),
  ]);
  const contextRegistry = useOptionalTemplateRegistry();
  const notebookPath = file ?? contextPath;

  const outcome = useAsyncValue(
    useObservable(
      useMemo(() => {
        const resolveNotebook = resolver?.resolveNotebook?.bind(resolver);
        if (notebookPath === undefined || !resolver || resolveNotebook === undefined) {
          return of<ResolveOutcome>({ resolution: null });
        }
        return resolver.revision$(pathToFileId(notebookPath)).pipe(
          switchMap(() =>
            from(resolveNotebook(notebookPath)).pipe(
              map((resolution): ResolveOutcome => ({ resolution })),
              catchError((error: unknown) => of<ResolveOutcome>({ error })),
            ),
          ),
          abortableShareReplay(),
        );
      }, [resolver, notebookPath]),
    ),
  );
  if ('error' in outcome) {
    throw outcome.error;
  }
  const sources = outcome.resolution?.contextDocuments;

  return useMemo<NotebookCellScope>(() => {
    // Authored paths resolve inside `@frames/` only. The notebook panel's
    // runtime names a document under `.local/notebooks/`.
    const documentPath = contextRegistry?.fileId ?? runtime?.frame.document.path;
    const path =
      notebookPath ?? (documentPath?.startsWith(`${FRAMES_DIR}/`) ? documentPath : null) ?? null;
    // A notebook outside any frame has no templates of its own to register.
    const root =
      runtime?.frame.document ??
      (notebookPath === undefined ? null : { path: notebookPath, definition: {} });
    if (root === null) {
      return { path, templateRegistry: null };
    }
    const parent =
      contextRegistry ?? createTemplateRegistry(root, runtime?.frame.contextDocuments ?? []);
    const registry =
      sources === undefined || sources.length === 0
        ? parent
        : extendTemplateRegistry(parent, sources);
    return {
      path,
      templateRegistry: notebookPath === undefined ? registry : registry.forFile(notebookPath),
    };
  }, [notebookPath, runtime, sources, contextRegistry]);
}

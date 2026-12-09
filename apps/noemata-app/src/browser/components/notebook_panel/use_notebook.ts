import { useCallback, useEffect, useRef, useState } from 'react';
import { FileNotFoundError, hashFileContents, textContents } from '@noemata/cwd/file_system';
import { useLocalStorage } from '../../hooks/use_local_storage.ts';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';
import { toaster } from '../../ui/toaster_instance.ts';
import type { ApplyExternalChange } from '../elements/md/pm/notebook_edit_context.ts';
import { generateNotebookName } from './notebook_name.ts';
import { parseNotebook, notebookPath, serializeNotebook } from './notebook_storage.ts';

/** localStorage key holding the path of the last-opened notebook (restored on mount). */
const NOTEBOOK_LAST_PATH_KEY = 'noemata:notebook:last-path';
const SAVE_DEBOUNCE_MS = 400;

export interface Notebook {
  /** Path of the active notebook, or null for an unsaved draft. */
  path: string | null;
  /**
   * Stable identity of the open document, changing only when a different
   * notebook is opened (select/create/reset) — not when a draft is first
   * persisted. The editor keys its seeding on this, so saving a draft doesn't
   * reset the cursor.
   */
  key: string;
  title: string;
  body: string;
  setTitle(value: string): void;
  setBody(value: string): void;
  /** Load an existing notebook by path (flushing any pending edits first). */
  select(path: string): void;
  /** Start a fresh draft, persisting pending edits to the current notebook. */
  create(): void;
  /** Drop the active notebook to an empty draft without saving (post-delete). */
  reset(): void;
  /**
   * Registers the editor's merge handler, used to fold an external rewrite into
   * the live document when the user has unsaved edits (see {@link ApplyExternalChange}).
   */
  registerApplyExternal(apply: ApplyExternalChange | null): void;
}

interface NotebookState {
  path: string | null;
  title: string;
  body: string;
}

const EMPTY: NotebookState = { path: null, title: '', body: '' };

/**
 * The active notebook: its content, edits, and persistence. A notebook is a
 * draft (`path === null`) until the first keystroke, at which point it is
 * written to a generated path; subsequent edits autosave on a short debounce.
 * The active path is remembered across reloads, so reopening the panel restores
 * the last notebook — there is always one selected (an empty draft at worst).
 *
 * `.local` notebooks are single-user, so saves are unconditional (no CAS);
 * external edits reconcile through the list's workspace subscription.
 */
export function useNotebook(): Notebook {
  const { workingDirectory: workspace } = useWorkspaceContext();
  const [storedPath, setStoredPath] = useLocalStorage<string | null>(
    NOTEBOOK_LAST_PATH_KEY,
    () => null,
  );

  const [state, setState] = useState<NotebookState>(EMPTY);
  // Bumped on every document switch so the editor re-seeds; see `Notebook.key`.
  const [sessionKey, setSessionKey] = useState(0);

  const pathRef = useRef<string | null>(null);
  const titleRef = useRef('');
  const bodyRef = useRef('');
  const dirtyRef = useRef(false);
  // Hash of the content we last wrote or loaded: lets the file subscription tell
  // our own save echoes (same hash) from genuine external edits.
  const lastSyncedHashRef = useRef<string | null>(null);
  // Body of the last content we wrote or loaded: the three-way merge base when an
  // external edit arrives while the editor has unsaved changes.
  const lastSyncedBodyRef = useRef('');
  // Title of the last content we wrote or loaded: lets an external edit adopt the
  // agent's title only when the user hasn't edited the title themselves.
  const lastSyncedTitleRef = useRef('');
  // The editor's merge handler, registered from the live editor (see
  // `registerApplyExternal`); null when no editable editor is mounted.
  const applyExternalRef = useRef<ApplyExternalChange | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const registerApplyExternal = useCallback((apply: ApplyExternalChange | null) => {
    applyExternalRef.current = apply;
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

  const apply = useCallback(
    (next: NotebookState) => {
      pathRef.current = next.path;
      titleRef.current = next.title;
      bodyRef.current = next.body;
      lastSyncedBodyRef.current = next.body;
      lastSyncedTitleRef.current = next.title;
      dirtyRef.current = false;
      setState(next);
      setSessionKey((value) => value + 1);
      setStoredPath(next.path);
    },
    [setStoredPath],
  );

  // Snapshots refs synchronously (before the first await) so callers can flush
  // the current content and then immediately switch documents without the write
  // racing the new content.
  const save = useCallback(async () => {
    clearTimer();
    if (!dirtyRef.current) {
      return;
    }
    const title = titleRef.current;
    const body = bodyRef.current;
    if (pathRef.current === null) {
      if (!title.trim() && !body.trim()) {
        return;
      }
      const created = notebookPath(generateNotebookName());
      pathRef.current = created;
      setState((prev) => ({ ...prev, path: created }));
      setStoredPath(created);
    }
    dirtyRef.current = false;
    const contents = {
      string: serializeNotebook({ title, body, updated: new Date().toISOString() }),
    };
    const hash = hashFileContents(contents);
    // Advance the synced baseline optimistically so our own write echoing back
    // through the watcher is recognized before it arrives; revert on failure.
    const prevHash = lastSyncedHashRef.current;
    const prevBody = lastSyncedBodyRef.current;
    const prevTitle = lastSyncedTitleRef.current;
    lastSyncedHashRef.current = hash;
    lastSyncedBodyRef.current = body;
    lastSyncedTitleRef.current = title;
    try {
      await workspace.write({
        path: pathRef.current,
        contents,
        condition: { always: {} },
        hash,
      });
    } catch {
      lastSyncedHashRef.current = prevHash;
      lastSyncedBodyRef.current = prevBody;
      lastSyncedTitleRef.current = prevTitle;
      dirtyRef.current = true;
      toaster.create({
        type: 'error',
        closable: true,
        title: 'Couldn’t save notebook',
        description: 'Your changes are kept here; they’ll save on your next edit.',
      });
    }
  }, [workspace, clearTimer, setStoredPath]);

  const scheduleSave = useCallback(() => {
    clearTimer();
    timerRef.current = setTimeout(() => void save(), SAVE_DEBOUNCE_MS);
  }, [clearTimer, save]);

  const setTitle = useCallback(
    (value: string) => {
      titleRef.current = value;
      dirtyRef.current = true;
      setState((prev) => ({ ...prev, title: value }));
      scheduleSave();
    },
    [scheduleSave],
  );

  const setBody = useCallback(
    (value: string) => {
      bodyRef.current = value;
      dirtyRef.current = true;
      setState((prev) => ({ ...prev, body: value }));
      scheduleSave();
    },
    [scheduleSave],
  );

  const create = useCallback(() => {
    void save();
    apply(EMPTY);
  }, [save, apply]);

  const reset = useCallback(() => {
    clearTimer();
    dirtyRef.current = false;
    apply(EMPTY);
  }, [clearTimer, apply]);

  const select = useCallback(
    (next: string) => {
      void save();
      void (async () => {
        try {
          const file = await workspace.read({ path: next });
          lastSyncedHashRef.current = hashFileContents(file.contents);
          const { title, body } = parseNotebook(textContents(file.contents));
          // `apply` also sets lastSyncedBodyRef/lastSyncedTitleRef from these.
          apply({ path: next, title, body });
        } catch {
          apply(EMPTY);
        }
      })();
    },
    [save, apply, workspace],
  );

  // Restore the last-selected notebook once on mount.
  const restoredRef = useRef(false);
  const storedPathRef = useRef(storedPath);
  useEffect(() => {
    if (restoredRef.current) {
      return;
    }
    restoredRef.current = true;
    if (storedPathRef.current) {
      select(storedPathRef.current);
    }
  }, [select]);

  // React to the open notebook's file changing underneath us (e.g. an agent
  // edit). Our own saves echo back through the watcher with an unchanged hash and
  // are ignored. Both idle and mid-edit changes are folded into the live document
  // through the same three-way merge — an idle change is just a zero-conflict
  // merge, which (unlike a re-seed) maps the selection and leaves scroll intact.
  // Scoped to the open path; inert for an unsaved draft.
  useEffect(() => {
    const path = state.path;
    if (!path) {
      return undefined;
    }
    let cancelled = false;
    const unsubscribe = workspace.subscribe({ patterns: [path] }, () => {
      void (async () => {
        try {
          const file = await workspace.read({ path });
          if (cancelled) {
            return;
          }
          const incomingHash = hashFileContents(file.contents);
          if (incomingHash === lastSyncedHashRef.current) {
            return; // our own save echoing back through the watcher
          }
          const { title, body } = parseNotebook(textContents(file.contents));
          const wasDirty = dirtyRef.current;
          const conflicts = applyExternalRef.current?.(lastSyncedBodyRef.current, body);
          if (conflicts === undefined) {
            // No live editor to merge into (e.g. the lazy editor is still
            // mounting). Fall back to a full re-seed once it exists.
            lastSyncedHashRef.current = incomingHash;
            apply({ path, title, body });
            return;
          }
          lastSyncedHashRef.current = incomingHash;
          lastSyncedBodyRef.current = body;
          if (!wasDirty) {
            // The editor now matches disk; clear the dirty flag and pending save
            // the merge's own change event raised, so an idle change doesn't echo
            // a redundant write back.
            dirtyRef.current = false;
            clearTimer();
          }
          // The merge reconciles the body; carry the agent's title too, unless the
          // user has their own unsaved title edit.
          if (title !== titleRef.current && titleRef.current === lastSyncedTitleRef.current) {
            titleRef.current = title;
            setState((prev) => ({ ...prev, title }));
          }
          lastSyncedTitleRef.current = title;
          if (conflicts > 0) {
            toaster.create({
              type: 'info',
              closable: true,
              title: 'Agent edited this notebook',
              description:
                conflicts === 1
                  ? 'One change overlapped your unsaved edits and was kept as yours.'
                  : `${conflicts} changes overlapped your unsaved edits and were kept as yours.`,
            });
          }
        } catch (error) {
          if (FileNotFoundError.is(error)) {
            return; // deleted concurrently; the list subscription handles removal
          }
          // A transient read failure or an unmergeable rewrite — surface it rather
          // than silently leaving the editor out of sync; the baseline isn't
          // advanced, so the next change retries.
          toaster.create({
            type: 'error',
            closable: true,
            title: 'Couldn’t sync this notebook',
            description: 'It changed on disk but couldn’t be loaded.',
          });
        }
      })();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [workspace, state.path, apply, clearTimer]);

  // Flush a pending save when the panel unmounts.
  useEffect(() => () => void save(), [save]);

  return {
    path: state.path,
    key: String(sessionKey),
    title: state.title,
    body: state.body,
    setTitle,
    setBody,
    select,
    create,
    reset,
    registerApplyExternal,
  };
}

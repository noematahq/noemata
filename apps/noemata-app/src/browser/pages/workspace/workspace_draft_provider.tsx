import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import { publishCommand } from '@noemata/deployment/publication/publish_command.ts';
import type {
  DraftStatusResponse,
  PreviewResponse,
  PublishResponse,
  ValidationResponse,
  ValidationUpdateDTO,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import { ensureError } from '@noemata/std/error.ts';
import { ResponseError } from '@noemata/tinyschema/oats';
import { useClient } from '../../client/use_client.ts';
import { createPublicationAPI } from '../../commands/publication_api.ts';
import { publicationOperations } from '../../commands/publication_command.ts';
import {
  CommandRun,
  type CommandRunOutcome,
  type CommandRunView,
} from '../../commands/run/command_run.ts';
import { useFileEditorContext } from '../../components/editor_panel/use_file_editor_context.ts';
import { useDraftStatus } from '../../draft_status/use_draft_status.ts';
import type {
  ConflictSide,
  PublishIssue,
  PublishPhase,
  PublishPlanned,
  PublishProgress,
  PublishObjects,
  PublishValidation,
} from './publish_types.ts';
import {
  WorkspaceDraftContext,
  type WorkspaceDraftContextValue,
} from './workspace_draft_context.ts';

const UNSAVED_FILES = 'Save the files that are open in the editor, then try again.';

/** Validation and plan results for one draft status; each result is `null` until its request finishes. */
interface DraftResults {
  status: DraftStatusResponse;
  /** The preview containing the plans, or the reason the request failed. */
  plan: { result: PreviewResponse } | { failed: { message: string } } | null;
  /** The schema validation: its findings, or why it could not run. */
  schema: { issues: readonly PublishIssue[] } | { failed: { message: string } } | null;
  /** The findings of the online render. */
  online: readonly PublishIssue[] | null;
}

/** Delay before reading a plan for a new draft status, allowing a burst of changes to settle. */
const PLAN_DELAY_MS = 300;

const NO_ISSUES: readonly PublishIssue[] = [];

/** The publish run in the flyout and the controller that stops it. */
interface PublishRun {
  view: CommandRunView;
  controller: AbortController;
}

/** Whether `error` or its wrapped response error has status code 409. */
function isStale(error: unknown): boolean {
  const cause = CommandFailedError.is(error) ? error.cause : error;
  return cause instanceof ResponseError && cause.statusCode === 409;
}

/**
 * Stores validation results, the publication plan, and publication outcome.
 * Reads a plan for each draft status while a page watches it. Schema and
 * online validation run on request and use the draft's version of every
 * conflict. Publishing runs schema validation and records its findings if
 * validation refuses publication. Results remain visible until the status
 * changes; requests end when the provider unmounts.
 *
 * Must be rendered inside `DraftStatusProvider` and `FileEditorProvider`.
 */
export function WorkspaceDraftProvider({ children }: { children: ReactNode }) {
  const client = useClient();
  const publication = useMemo(() => createPublicationAPI(client), [client]);
  const operations = useMemo(() => publicationOperations(publication), [publication]);
  const { status, reload } = useDraftStatus();
  const { store } = useFileEditorContext();

  const [request, setRequest] = useState<'schema' | 'online' | 'publishing' | null>(null);
  const [results, setResults] = useState<DraftResults | null>(null);
  const [progress, setProgress] = useState<PublishProgress | null>(null);
  const [outcome, setOutcome] = useState<{
    phase: PublishPhase;
    status: DraftStatusResponse | null;
  } | null>(null);
  const [resolving, setResolving] = useState<ReadonlyMap<string, ConflictSide>>(() => new Map());
  const [planWatchers, setPlanWatchers] = useState(0);
  const [run, setRun] = useState<PublishRun | null>(null);

  // Unmounting aborts the provider's requests. The server continues a
  // publication it has already accepted.
  const controllerRef = useRef<AbortController | null>(null);
  // Aborts a user-started validation. The server stops the validation when the request ends.
  const checkRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    return () => controller.abort();
  }, []);

  // Ignore results for a draft status that is no longer current.
  const shownStatus = useRef(status);
  useEffect(() => {
    shownStatus.current = status;
  }, [status]);
  const record = useCallback(
    (forStatus: DraftStatusResponse, patch: Partial<Omit<DraftResults, 'status'>>) => {
      if (shownStatus.current !== forStatus) {
        return;
      }
      setResults((previous) => ({
        plan: null,
        schema: null,
        online: null,
        ...(previous?.status === forStatus ? previous : null),
        status: forStatus,
        ...patch,
      }));
    },
    [],
  );

  // Read one preview per draft status with changes and no conflicts; a
  // preview of a conflicted draft fails.
  const watched = planWatchers > 0;
  const planned = results !== null && results.status === status && results.plan !== null;
  useEffect(() => {
    if (
      !watched ||
      planned ||
      status === null ||
      status.changes.length === 0 ||
      status.conflicts.length > 0
    ) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      publication.preview({ validate: false }, controller.signal).then(
        (result) => record(status, { plan: { result } }),
        (error: unknown) => {
          if (!controller.signal.aborted) {
            record(status, { plan: { failed: { message: ensureError(error).message } } });
          }
        },
      );
    }, PLAN_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [planned, publication, record, status, watched]);
  const watchPlan = useCallback(() => {
    setPlanWatchers((count) => count + 1);
    return () => setPlanWatchers((count) => count - 1);
  }, []);

  const entries = useMemo(
    () =>
      new Map(
        [...(status?.changes ?? []), ...(status?.conflicts ?? [])].map((entry) => [
          entry.path,
          entry,
        ]),
      ),
    [status],
  );
  const current = results !== null && results.status === status ? results : null;
  const plan = current?.plan ?? null;
  const objects = useMemo<PublishPlanned<PublishObjects>>(() => {
    if (plan === null) {
      return { loading: {} };
    }
    if ('failed' in plan) {
      return plan;
    }
    return { ready: { changes: plan.result.objects, unresolved: plan.result.unresolved } };
  }, [plan]);

  const schema = useMemo<PublishValidation>(
    () =>
      current !== null && current.schema !== null
        ? 'failed' in current.schema
          ? current.schema
          : { checked: current.schema }
        : // The online validation validates the schema first.
          request === 'schema' || request === 'online'
          ? { checking: { progress: null } }
          : { idle: {} },
    [current, request],
  );
  const online = useMemo<PublishValidation>(
    () =>
      request === 'online'
        ? { checking: { progress } }
        : current !== null && current.online !== null
          ? { checked: { issues: current.online } }
          : { idle: {} },
    [current, progress, request],
  );
  const issues = useMemo(() => {
    const schemaIssues = 'checked' in schema ? schema.checked.issues : NO_ISSUES;
    const onlineIssues = 'checked' in online ? online.checked.issues : NO_ISSUES;
    return schemaIssues.length + onlineIssues.length === 0
      ? NO_ISSUES
      : [...schemaIssues, ...onlineIssues];
  }, [online, schema]);
  const phase = useMemo<PublishPhase>(
    () =>
      request === 'publishing'
        ? { publishing: {} }
        : outcome !== null && outcome.status === status
          ? outcome.phase
          : { ready: {} },
    [outcome, request, status],
  );

  // The actions read the latest status and store through this ref, so a
  // consumer holds one function per action for the provider's lifetime.
  const latest = useRef({ status, store, reload, entries });
  useEffect(() => {
    latest.current = { status, store, reload, entries };
  });

  const fail = useCallback((error: unknown) => {
    setOutcome({
      phase: { failed: { message: ensureError(error).message } },
      status: latest.current.status,
    });
  }, []);

  /** Starts a request against saved files. Returns `null` when the editor has unsaved edits. */
  const begin = useCallback(
    (kind: 'schema' | 'online' | 'publishing'): AbortSignal | null => {
      if (latest.current.store.hasUnsavedChanges()) {
        fail(UNSAVED_FILES);
        return null;
      }
      setRequest(kind);
      setOutcome(null);
      return controllerRef.current!.signal;
    },
    [fail],
  );

  /** The schema findings of a validation or publication response. */
  const schemaIssuesOf = (result: Pick<ValidationResponse, 'issues'>) => ({
    schema: { issues: result.issues.filter((issue) => issue.state === null) },
  });

  /** Runs static validation; online validation also renders frames against live data. */
  const check = useCallback(
    async (kind: 'schema' | 'online') => {
      const forStatus = latest.current.status;
      if (forStatus === null) {
        return;
      }
      const page = begin(kind);
      if (page === null) {
        return;
      }
      // The run replaces the previous result, so the validation shows as checking.
      record(forStatus, { schema: null, ...(kind === 'online' ? { online: null } : null) });
      const controller = new AbortController();
      checkRef.current = controller;
      const signal = AbortSignal.any([page, controller.signal]);
      try {
        const onUpdate = (update: ValidationUpdateDTO) => {
          if ('validated' in update) {
            record(forStatus, { schema: update.validated });
          } else {
            setProgress(update.progress);
          }
        };
        const result =
          kind === 'online'
            ? await publication.test(signal, onUpdate)
            : await publication.validate(signal, onUpdate);
        record(forStatus, {
          ...schemaIssuesOf(result),
          ...(kind === 'online'
            ? { online: result.issues.filter((issue) => issue.state !== null) }
            : null),
        });
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        if (kind === 'schema') {
          record(forStatus, { schema: { failed: { message: ensureError(error).message } } });
        } else {
          fail(error);
        }
      } finally {
        setRequest(null);
        setProgress(null);
      }
    },
    [begin, fail, publication, record],
  );
  const checkSchema = useCallback(() => void check('schema'), [check]);
  const checkOnline = useCallback(() => void check('online'), [check]);
  const cancelCheck = useCallback(() => checkRef.current?.abort(), []);

  /** Updates the page after publication succeeds, fails, or stops. */
  const settle = useCallback(
    async (forStatus: DraftStatusResponse, outcome: CommandRunOutcome<PublishResponse>) => {
      const { reload: reloadStatus } = latest.current;
      setRequest(null);
      if (outcome === null) {
        // A run stopped while committing may still publish on the server.
        await reloadStatus();
        return;
      }
      if ('error' in outcome) {
        if (isStale(outcome.error)) {
          setOutcome({ phase: { stale: {} }, status: await reloadStatus() });
        } else {
          fail(outcome.error);
        }
        return;
      }
      const result = outcome.value;
      if (result.outcome === 'invalid') {
        record(forStatus, schemaIssuesOf(result));
        return;
      }
      const fresh = await reloadStatus();
      if (result.outcome === 'published') {
        setOutcome({ phase: { published: { count: result.changes.length } }, status: fresh });
      }
    },
    [fail, record],
  );

  const publish = useCallback(
    (message: string, bumpRequiredVersion: boolean) => {
      const forStatus = latest.current.status;
      const page = begin('publishing');
      if (page === null || forStatus === null) {
        return;
      }
      run?.controller.abort();
      const controller = new AbortController();
      const trimmed = message.trim();
      const started = new CommandRun(
        publishCommand,
        {
          ...(trimmed === '' ? null : { message: trimmed }),
          ...(bumpRequiredVersion ? { bump_required_version: true } : null),
        },
        operations,
        AbortSignal.any([page, controller.signal]),
      );
      void started.settled().then((outcome) => settle(forStatus, outcome));
      setRun({ view: started, controller });
    },
    [begin, operations, run, settle],
  );
  const closeRun = useCallback(() => {
    run?.controller.abort();
    setRun(null);
  }, [run]);

  /** Writes the selected side of each path after checking its draft hash against the status. */
  const resolve = useCallback(
    async (paths: readonly string[], take: ConflictSide) => {
      const { signal } = controllerRef.current!;
      const { reload: reloadStatus, entries: known } = latest.current;
      setResolving(
        (previous) => new Map([...previous, ...paths.map((path) => [path, take] as const)]),
      );
      try {
        const { data } = await client.post('/internal/deployment/resolve', {
          json: {
            resolutions: paths.map((path) => ({
              path,
              take,
              expected: known.get(path)?.draft ?? null,
            })),
          },
          signal,
        });
        const refused = data.results.find((result) => 'error' in result);
        await reloadStatus();
        if (refused !== undefined && 'error' in refused) {
          fail(refused.error.message);
        }
      } catch (error) {
        if (!signal.aborted) {
          fail(error);
        }
      } finally {
        setResolving((previous) => {
          const next = new Map(previous);
          for (const path of paths) {
            next.delete(path);
          }
          return next;
        });
      }
    },
    [client, fail],
  );

  const value = useMemo<WorkspaceDraftContextValue>(
    () => ({
      status,
      schema,
      online,
      objects,
      phase,
      issues,
      entries,
      resolving,
      watchPlan,
      checkSchema,
      checkOnline,
      cancelSchema: request === 'schema' ? cancelCheck : null,
      cancelOnline: request === 'online' ? cancelCheck : null,
      publish,
      run: run?.view ?? null,
      closeRun,
      resolve,
    }),
    [
      cancelCheck,
      checkOnline,
      closeRun,
      checkSchema,
      entries,
      issues,
      objects,
      online,
      phase,
      request,
      resolve,
      resolving,
      run,
      publish,
      schema,
      status,
      watchPlan,
    ],
  );
  return <WorkspaceDraftContext value={value}>{children}</WorkspaceDraftContext>;
}

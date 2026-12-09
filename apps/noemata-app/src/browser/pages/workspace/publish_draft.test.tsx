// @vitest-environment happy-dom
import { useState, type ReactNode } from 'react';
import { of } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import type {
  DraftStatusResponse,
  PreviewResponse,
  PublishOptions,
  PublishProgressDTO,
  PublishResponse,
  ValidationEventDTO,
  ValidationResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { FailureDTO } from '@noemata/specs/api/common/errors.ts';
import type { PublicationResourcePlan } from '@noemata/specs/api/deployment/publication_plans.ts';
import { ConflictError, ResponseError } from '@noemata/tinyschema/oats';
import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import { AuthBootstrapContext } from '../../bootstrap/auth_bootstrap_context.ts';
import { ClientContext } from '../../client/client_provider_context.tsx';
import {
  AgentAttachments,
  AgentAttachmentsContext,
} from '../../components/agent_attachments/agent_attachments.ts';
import { FileEditorContext } from '../../components/editor_panel/file_editor_context.ts';
import type { FileEditorContextValue } from '../../components/editor_panel/file_editor_types.ts';
import { SidePanelContext } from '../../components/side_panel/side_panel_context.ts';
import type { SidePanelContextValue } from '../../components/side_panel/side_panel_types.ts';
import { DraftStatusContext } from '../../draft_status/draft_status_context.ts';
import { WorkspaceContext } from '../../workspace/workspace_context.ts';
import type { WorkspaceContextValue } from '../../workspace/workspace_types.ts';
import { PublishDraft } from './publish_draft.tsx';
import { WorkspaceDraftProvider } from './workspace_draft_provider.tsx';
import { WorkspaceViewProvider } from './workspace_view_provider.tsx';

afterEach(() => {
  cleanup();
});

const REVISION = { id: 'r1', generation: 1 };

const DRAFT: DraftStatusResponse = {
  revision: REVISION,
  changes: [{ path: '@frames/a.page.json', draft: 'h1', revision: 'h0', kind: 'modified' }],
  conflicts: [],
  local: [],
  behind: [],
  required_version_bump: null,
};

const PUBLISHED: DraftStatusResponse = { ...DRAFT, changes: [] };

function previewOf(overrides: Partial<PreviewResponse> = {}): PreviewResponse {
  return {
    served: REVISION,
    objects: { workflows: [], resources: [], connectors: [], secrets: [] },
    unresolved: [],
    issues: null,
    tables: null,
    ...overrides,
  };
}

function responseOf(overrides: Partial<PublishResponse> = {}): PublishResponse {
  return {
    served: REVISION,
    changes: [{ path: '@frames/a.page.json', kind: 'modified' }],
    behind: [],
    local: [],
    conflicts: [],
    resources: null,
    workflows: null,
    outcome: 'planned',
    published: null,
    issues: [],
    required_version_bump: null,
    ...overrides,
  };
}

const CLEAN: ValidationResponse = { ok: true, issues: [] };

/** The plan of a publication with `message`: a dry run that grants every approval. */
const planOf = (message: string): PublishOptions => ({
  message,
  validate: true,
  adopt_tables: true,
  bump_required_version: true,
  dry_run: true,
});

const ERROR = {
  target: 'a',
  path: '@frames/a.page.json',
  severity: 'error',
  message: 'Unknown template',
  pointer: null,
} as const;

/** Yields the result or a `failed` event for a thrown `ResponseError`. */
async function* events<TResult>(
  answer: () => TResult | Promise<TResult>,
): AsyncGenerator<{ result: TResult } | { failed: FailureDTO }> {
  try {
    yield { result: await answer() };
  } catch (error) {
    if (!(error instanceof ResponseError)) {
      throw error;
    }
    yield {
      failed: { code: error.code, status_code: error.statusCode, message: error.message },
    };
  }
}

async function* renderingEvents(
  progress: PublishProgressDTO,
  signal: AbortSignal,
): AsyncGenerator<ValidationEventDTO> {
  yield { validated: { issues: [] } };
  yield { progress };
  await new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

interface Answers {
  /** The response to a preview, or a promise of it. The default plans one change without workflow or resource plans. */
  preview?: () => PreviewResponse | Promise<PreviewResponse>;
  /** The response to a validation, from its route, or a promise of it. The default finds nothing. */
  validate?: (route: 'validate' | 'test') => ValidationResponse | Promise<ValidationResponse>;
  /** The response to a publication or its dry run with `options`. */
  publish?: (options: PublishOptions) => PublishResponse;
  /** The paths of the served revision's listing. */
  served?: readonly string[];
  /** The message of the error the served revision's listing fails with. */
  servedError?: string;
  /** The response to every other POST, or a promise of it. */
  other?: () => unknown;
  /**
   * Progress reported by an online validation after static validation passes. The request remains
   * pending until its signal aborts.
   */
  rendering?: PublishProgressDTO;
}

/**
 * Renders the page with the validations over a client that answers each POST
 * from `answers` and records the request. `reload` replaces the draft status
 * with `next`, and the status starts as `initial`.
 */
function renderDraft(
  answers: Answers,
  next: DraftStatusResponse = DRAFT,
  initial: DraftStatusResponse = DRAFT,
) {
  const requests: { path: string; json?: unknown }[] = [];
  const edited: string[] = [];
  const attached = new AgentAttachments();
  const client = {
    post: async (path: string, options: { json?: unknown; signal: AbortSignal }) => {
      requests.push({ path, ...('json' in options ? { json: options.json } : null) });
      switch (path) {
        case '/internal/deployment/preview':
          return { status: 200, data: await (answers.preview?.() ?? previewOf()) };
        case '/internal/deployment/publish':
          return {
            status: 200,
            data: events(() => answers.publish?.(options.json as PublishOptions) ?? responseOf()),
          };
        case '/internal/deployment/validate':
          return { status: 200, data: events(() => answers.validate?.('validate') ?? CLEAN) };
        case '/internal/deployment/test': {
          const { rendering } = answers;
          return rendering !== undefined
            ? { status: 200, data: renderingEvents(rendering, options.signal) }
            : { status: 200, data: events(() => answers.validate?.('test') ?? CLEAN) };
        }
        default:
          return { status: 200, data: await answers.other?.() };
      }
    },
  } as unknown as APIClient;
  const editor = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ handles: new Map() }),
      activePath: null,
      hasUnsavedChanges: () => false,
    },
    openFile: (path: string) => edited.push(path),
  } as unknown as FileEditorContextValue;
  const sidePanel = {
    agent: { isOpen: false, open: () => {}, close: () => {} },
  } as unknown as SidePanelContextValue;
  const bootstrap = { working_directory: undefined } as unknown as AuthContextResponse;
  const listed: string[] = [];
  const workspace = {
    // The draft's frame store holds no frames or packs.
    frameStore: {
      getFileFrames: () => [],
      frameTree$: of({ packs: new Map() }),
      listPacks: async () => [],
    },
    listRevision: async (revision: string) => {
      listed.push(revision);
      if (answers.servedError !== undefined) {
        throw new Error(answers.servedError);
      }
      return [...(answers.served ?? [])];
    },
    workingDirectory: {
      read: async ({ path }: { path: string }) => ({
        path,
        hash: 'h1',
        contents: { string: '{}' },
      }),
    },
  } as unknown as WorkspaceContextValue;

  function Harness({ children }: { children: ReactNode }) {
    const [status, setStatus] = useState(initial);
    return (
      <DraftStatusContext
        value={{
          status,
          reload: async () => {
            setStatus(next);
            return next;
          },
        }}
      >
        {children}
      </DraftStatusContext>
    );
  }

  render(
    <ChakraProvider value={defaultSystem}>
      <ClientContext.Provider value={client}>
        <WorkspaceContext.Provider value={workspace}>
          <FileEditorContext value={editor}>
            <AuthBootstrapContext value={bootstrap}>
              <SidePanelContext value={sidePanel}>
                <AgentAttachmentsContext value={attached}>
                  <Harness>
                    <WorkspaceDraftProvider>
                      <WorkspaceViewProvider paths={[]}>
                        <PublishDraft />
                      </WorkspaceViewProvider>
                    </WorkspaceDraftProvider>
                  </Harness>
                </AgentAttachmentsContext>
              </SidePanelContext>
            </AuthBootstrapContext>
          </FileEditorContext>
        </WorkspaceContext.Provider>
      </ClientContext.Provider>
    </ChakraProvider>,
  );
  return { requests, edited, attached, listed };
}

const publishButton = () => screen.getByRole('button', { name: /Publish 1 change/ });

const PLAN = { path: '/internal/deployment/preview', json: { validate: false } };

/** Returns requests other than the plan request. */
function sent(requests: readonly { path: string; json?: unknown }[]) {
  return requests.filter(({ path }) => path !== PLAN.path);
}

/** Opens Workspace files and its Files group, which lists `@frames/a.page.json`. */
async function openFiles() {
  await openWorkspaceFiles();
  fireEvent.click(await screen.findByRole('button', { name: /^Files/, expanded: false }));
}

/** Opens the Workspace files row, which starts closed. */
async function openWorkspaceFiles() {
  fireEvent.click(await screen.findByRole('button', { name: /^Workspace files/, expanded: false }));
}

/** Waits until the tree and the definitions are shown. */
async function treeShown() {
  await screen.findByRole('button', { name: /^Workspace files/ });
  await waitFor(() => expect(screen.queryByLabelText('Checking definitions')).toBeNull());
}

/** Returns the Discard button of the open confirmation dialog. */
async function confirmDiscard() {
  const dialog = await screen.findByRole('alertdialog');
  return within(dialog).getByRole('button', { name: 'Discard' });
}

const runSchema = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Run schema validation' }));

/** Validates the schema and waits for a result without findings, which enables Publish. */
async function validateSchema() {
  runSchema();
  await screen.findByText('Schema validation: no problems found');
}

describe('PublishDraft', () => {
  it('reads the plan without validating, and allows publishing before a validation runs', async () => {
    const { requests } = renderDraft({});
    await treeShown();
    expect({
      requests,
      schema: screen.queryByRole('button', { name: 'Run schema validation' }) !== null,
      schemaStatus: screen.getByText('Schema validation').textContent,
      publishDisabled: publishButton().hasAttribute('disabled'),
    }).toEqual({
      requests: [PLAN],
      schema: true,
      schemaStatus: 'Schema validation: not run',
      publishDisabled: false,
    });
  });

  it('validates the schema on request and blocks publishing on its errors', async () => {
    const { requests } = renderDraft({
      validate: () => ({ ok: false, issues: [{ ...ERROR, state: null }] }),
    });
    runSchema();
    await screen.findByText('1 error — fix the errors before you publish');

    expect({
      sent: sent(requests),
      publishDisabled: publishButton().hasAttribute('disabled'),
      runAgain: screen.queryByRole('button', { name: 'Run again schema validation' }) !== null,
    }).toEqual({
      sent: [{ path: '/internal/deployment/validate' }],
      publishDisabled: true,
      runAgain: true,
    });
  });

  it('runs the online validation on request, which also validates the schema', async () => {
    const { requests } = renderDraft({
      validate: (route) => ({
        ok: route === 'validate',
        issues: route === 'test' ? [{ ...ERROR, state: 'default' }] : [],
      }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Run online validation' }));
    await screen.findByText('1 error — fix the errors before you publish');

    expect({
      sent: sent(requests),
      schema: screen.queryByText('Schema validation: no problems found') !== null,
      publishDisabled: publishButton().hasAttribute('disabled'),
    }).toEqual({
      sent: [{ path: '/internal/deployment/test' }],
      schema: true,
      publishDisabled: true,
    });
  });

  it('shows the schema result and the progress of a running online validation, and cancels it on request', async () => {
    renderDraft({
      rendering: { target: '@frames/a', state: 'default', index: 3, total: 9, failed: 1 },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Run online validation' }));
    await screen.findByText('Online validation: rendering 3 of 9, 1 failed');
    expect({
      frame: screen.queryByText('@frames/a') !== null,
      schema: screen.queryByText('Schema validation: no problems found') !== null,
    }).toEqual({ frame: true, schema: true });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel online validation' }));
    await screen.findByRole('button', { name: 'Run online validation' });
    expect({
      schema: screen.queryByText('Schema validation: no problems found') !== null,
      publishDisabled: publishButton().hasAttribute('disabled'),
    }).toEqual({ schema: true, publishDisabled: false });
  });

  it('groups the changed definitions by kind and lists the changed files that affect each one', async () => {
    const change = {
      served_key: null,
      proposed_key: 'k1',
      definitions: null,
      kind: 'added' as const,
    };
    renderDraft({
      preview: () =>
        previewOf({
          objects: {
            workflows: [
              {
                ...change,
                ref: '@frames/detectors.workflows.json#latency',
                path: '@frames/detectors.workflows.json',
                name: 'latency',
                changed_by: ['@frames/a.page.json'],
              },
            ],
            resources: [
              {
                ...change,
                ref: '@frames/logs.resources.json#by_service',
                path: '@frames/logs.resources.json',
                name: 'by_service',
                changed_by: ['@frames/a.page.json'],
              },
            ],
            connectors: [],
            secrets: [],
          },
        }),
    });
    await openWorkspaceFiles();
    fireEvent.click(await screen.findByRole('button', { name: /Workflows/ }));
    fireEvent.click(await screen.findByRole('button', { name: /latency/ }));
    await screen.findByText('Changed by');
    expect(
      ['Changes (1)', 'Workflows', 'Resources', 'Files', 'by_service'].map(
        (text) => screen.queryByText(text) !== null,
      ),
    ).toEqual([true, true, true, true, false]);
  });

  it('shows the definition difference of a modified object', async () => {
    renderDraft({
      preview: () =>
        previewOf({
          objects: {
            workflows: [
              {
                served_key: 'k0',
                proposed_key: 'k1',
                definitions: { served: '{}', proposed: '{ "schedule": {} }' },
                kind: 'modified',
                ref: '@frames/detectors.workflows.json#latency',
                path: '@frames/detectors.workflows.json',
                name: 'latency',
                changed_by: ['@frames/a.page.json'],
              },
            ],
            resources: [],
            connectors: [],
            secrets: [],
          },
        }),
    });
    await openWorkspaceFiles();
    fireEvent.click(await screen.findByRole('button', { name: /Workflows/ }));
    fireEvent.click(await screen.findByRole('button', { name: /latency/ }));
    expect(
      await screen.findByText('Definition changes since the published version'),
    ).not.toBeNull();
  });

  it('places a deleted file under its served frame', async () => {
    const deleted = '@frames/legacy/index.page.json';
    const status: DraftStatusResponse = {
      ...DRAFT,
      changes: [{ path: deleted, draft: null, revision: 'h0', kind: 'deleted' }],
    };
    const { listed } = renderDraft(
      { served: ['@frames/legacy/index.frame.json', deleted] },
      status,
      status,
    );
    await openWorkspaceFiles();
    await screen.findByRole('button', { name: /^legacy/ });
    expect(listed).toEqual(['r1']);
  });

  it('lists deleted files at the root when the served revision cannot be listed', async () => {
    const deleted = '@frames/legacy/index.page.json';
    const status: DraftStatusResponse = {
      ...DRAFT,
      changes: [{ path: deleted, draft: null, revision: 'h0', kind: 'deleted' }],
    };
    renderDraft({ servedError: 'Network error' }, status, status);
    await screen.findByText(/Some deleted files could not be matched to their frames/);
    await openFiles();
    expect(screen.queryByText(deleted)).not.toBeNull();
  });

  it('lists only the Files group when no definition changed', async () => {
    renderDraft({});
    await treeShown();
    expect(
      [
        screen.queryByText('Changes (1)'),
        screen.queryByText('Workflows'),
        screen.queryByLabelText('Checking definitions'),
      ].map((element) => element !== null),
    ).toEqual([true, false, false]);
  });

  it('plans, publishes with the message, and shows the result over the new status', async () => {
    const { requests } = renderDraft(
      {
        publish: (options) =>
          options.dry_run === true
            ? responseOf()
            : responseOf({ outcome: 'published', published: { id: 'r2', generation: 2 } }),
      },
      PUBLISHED,
    );
    await validateSchema();
    fireEvent.change(screen.getByPlaceholderText(/Describe your changes/), {
      target: { value: ' Update a ' },
    });
    fireEvent.click(publishButton());

    await screen.findByText(/Published 1 change/);
    expect({
      sent: sent(requests),
      nothingLeft: screen.queryByText(/Nothing to publish/) !== null,
    }).toEqual({
      sent: [
        { path: '/internal/deployment/validate' },
        { path: '/internal/deployment/publish', json: planOf('Update a') },
        {
          path: '/internal/deployment/publish',
          json: {
            message: 'Update a',
            validate: true,
            adopt_tables: false,
            bump_required_version: false,
          },
        },
      ],
      nothingLeft: true,
    });
  });

  it('asks in the flyout to adopt a table, and publishes with the approval', async () => {
    const resources: PublicationResourcePlan = {
      deployment: 'noemata',
      tables: [],
      retiring: [],
      refusals: [],
      notices: [],
      adoptions: [
        {
          resource: 'tables.resources.json#events',
          table: 'default.events',
          replaced_comment: null,
        },
      ],
      releases: [],
    };
    const { requests } = renderDraft(
      {
        publish: (options) =>
          options.dry_run === true
            ? responseOf({ resources })
            : responseOf({ outcome: 'published', published: { id: 'r2', generation: 2 } }),
      },
      PUBLISHED,
    );
    await validateSchema();
    fireEvent.click(publishButton());

    await screen.findByText('Make the deployment "noemata" the owner of default.events?');
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));

    await screen.findByText(/Published 1 change/);
    expect(sent(requests).slice(1)).toEqual([
      { path: '/internal/deployment/publish', json: planOf('Publish') },
      {
        path: '/internal/deployment/publish',
        json: {
          message: 'Publish',
          validate: true,
          adopt_tables: true,
          bump_required_version: false,
        },
      },
    ]);
  });

  it('shows the findings of a publication that failed validation without a validation run', async () => {
    renderDraft({
      publish: () => responseOf({ outcome: 'invalid', issues: [{ ...ERROR, state: null }] }),
    });
    await treeShown();
    fireEvent.click(publishButton());
    await screen.findByText('1 error — fix the errors before you publish');
    expect(publishButton().hasAttribute('disabled')).toBe(true);
  });

  it('reports a publication that another publication made stale', async () => {
    renderDraft({
      publish: () => {
        throw new ConflictError('The deployment has a newer revision.');
      },
    });
    await validateSchema();
    fireEvent.click(publishButton());
    await screen.findByText(/Someone published while you were reviewing/);
  });

  it('shows the difference of a change under its row and opens the file in the editor', async () => {
    const { requests, edited } = renderDraft({
      other: () => ({
        results: [
          { file: { path: '@frames/a.page.json', hash: 'h0', contents: { string: '{}' } } },
        ],
      }),
    });
    await openFiles();
    const row = screen.getByRole('button', { name: /a\.page\.json/, expanded: false });
    // The accordion handles a click on a trigger only while the trigger has focus.
    fireEvent.focus(row);
    fireEvent.click(row);
    await screen.findByText('Changes since the published version');
    fireEvent.click(screen.getByRole('button', { name: 'Edit @frames/a.page.json' }));

    expect({
      sent: sent(requests),
      edited,
      expanded: row.getAttribute('aria-expanded'),
    }).toEqual({
      sent: [
        {
          path: '/internal/deployment/read',
          json: { entries: [{ path: '@frames/a.page.json', hash: 'h0' }] },
        },
      ],
      edited: ['@frames/a.page.json'],
      expanded: 'true',
    });
  });

  it('discards one change, or every change, after confirmation', async () => {
    const { requests } = renderDraft({ other: () => ({ results: [{ success: {} }] }) });
    const resolution = {
      path: '/internal/deployment/resolve',
      json: { resolutions: [{ path: '@frames/a.page.json', take: 'theirs', expected: 'h1' }] },
    };
    await openFiles();
    fireEvent.click(screen.getByRole('button', { name: /Discard changes to/ }));
    expect(sent(requests)).toEqual([]);
    fireEvent.click(await confirmDiscard());
    await waitFor(() => expect(sent(requests)).toEqual([resolution]));
    // The dialog closes once the discard finishes.
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Discard all' }));
    fireEvent.click(await confirmDiscard());
    await waitFor(() => expect(sent(requests)).toEqual([resolution, resolution]));
  });

  it('keeps the discard dialog open with a spinner until the discard finishes', async () => {
    let finish = () => {};
    renderDraft({
      other: () =>
        new Promise((resolve) => {
          finish = () => resolve({ results: [{ success: {} }] });
        }),
    });
    await openFiles();
    fireEvent.click(screen.getByRole('button', { name: /Discard changes to/ }));
    fireEvent.click(await confirmDiscard());
    const pending = await screen.findByRole('button', { name: /Discarding…/ });
    expect(pending.hasAttribute('disabled')).toBe(true);

    finish();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('discards the selected changes together', async () => {
    const { requests } = renderDraft({ other: () => ({ results: [{ success: {} }] }) });
    await openFiles();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select @frames/a.page.json' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard (1)' }));
    fireEvent.click(await confirmDiscard());
    await waitFor(() =>
      expect(sent(requests)).toEqual([
        {
          path: '/internal/deployment/resolve',
          json: { resolutions: [{ path: '@frames/a.page.json', take: 'theirs', expected: 'h1' }] },
        },
      ]),
    );
  });

  it('adds a finding to the agent prompt', async () => {
    const { attached } = renderDraft({
      validate: () => ({ ok: false, issues: [{ ...ERROR, state: null }] }),
    });
    runSchema();
    fireEvent.click(await screen.findByRole('button', { name: /Add finding to chat/ }));
    expect(
      attached.current().map((attachment) => 'issue' in attachment && attachment.issue),
    ).toEqual([
      {
        file: { workspace_path: '@frames/a.page.json', absolute_path: null },
        severity: 'error',
        message: 'Unknown template',
        pointer: null,
        line: null,
        context: null,
      },
    ]);
  });

  it('shows a rerun as checking until its result arrives', async () => {
    let finish = () => {};
    const { requests } = renderDraft({
      validate: () =>
        new Promise((resolve) => {
          finish = () => resolve(CLEAN);
        }),
    });
    runSchema();
    await screen.findByText('Schema validation: checking…');
    finish();
    await screen.findByText('Schema validation: no problems found');

    fireEvent.click(screen.getByRole('button', { name: 'Run again schema validation' }));
    await screen.findByText('Schema validation: checking…');
    finish();
    await screen.findByText('Schema validation: no problems found');
    expect(sent(requests)).toEqual([
      { path: '/internal/deployment/validate' },
      { path: '/internal/deployment/validate' },
    ]);
  });

  it('disables the validations while the draft has no changes', () => {
    renderDraft({}, PUBLISHED, PUBLISHED);
    expect(
      screen.getByRole('button', { name: 'Run schema validation' }).hasAttribute('disabled'),
    ).toBe(true);
  });
});

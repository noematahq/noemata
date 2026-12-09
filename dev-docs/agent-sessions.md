# Agent sessions

This document describes agent panel sessions that continue after the browser tab closes or the API server restarts. The implementation is in `packages/noemata-api/src/server/api/agent/`.

## Goals

- Keep a turn running after its tab closes. Allow several sessions to run at once.
- Keep turns running across API server restarts, including development watcher reloads.
- Keep the Claude Agent SDK out of the API server process. Release memory used by turns and reads when their processes exit.
- Let turns run without an open tab. Send the user's current view with each prompt; run no tools in the browser.
- Show each session's status in the panel.
- Identify prompts by UUID throughout the panel, queue, and stored session.

## Scope

Agents run on personal instances. Session state is stored on the machine and has no owner check. `AgentSessions` is the only class that starts turn processes. A shared deployment can replace it with a process that runs turns elsewhere and scopes state by tenant and user.

The server's project directory is the agent's working directory. The app does not create worktrees.

## Turn process

`AgentTurnAdapter` defines command construction, input serialization, output parsing, and stored-session detection. `AgentSessions` owns the queue, detached processes, snapshots, and normalized event stream. Completion detection and command attribution use the adapter's parser. Provider SDKs are loaded only in the read child process through `createAgentDriver`.

`AGENT_PROVIDERS` lists supported provider IDs, display names, executable names, sign-in commands (`login`), and whether a provider supports a login check without a model request (`checks_login`). `GET /internal/agent/login_status` runs the provider's `AgentDriver.checkLogin` method. Codex checks `account/read` with `refreshToken: true`; Pi resolves the default model's credential through `ModelRuntime.getAuth`. Claude Code has no login check. A turn emits `login_required` for Claude Code assistant messages with `error: 'authentication_failed'` or `'oauth_org_not_allowed'`, Codex turn errors with `codexErrorInfo: 'unauthorized'`, and Pi `ModelsError`s with code `oauth`. Configuration discovery and working-directory resolution use `AGENT_PROVIDERS`. The auth context exposes a `providers` array with each enabled provider's `provider`, `default_model`, and `default_effort`. Supported providers are `claude_code` and `codex`.

Each Claude Code turn runs in a separate CLI process:

```
claude --print --input-format stream-json --output-format stream-json --verbose
  --session-id <uuid> | --resume <session_id> ...
```

The server starts the process in detached mode. The process reads its input from a file and appends stdout and stderr to the turn's events file. The detached process runs independently of the API server and continues after the server exits.

The server does not load the Claude Agent SDK to run a turn. The CLI writes `stream-json` lines that use SDK message types. `claudeCodeLineToEvents` converts those lines to `AgentEvent` values.

The input file contains one `stream-json` user message. The message's `uuid` is the prompt's message ID. Claude Code stores the prompt under that ID.

Codex turns run through the `codex-turn` mode of the bundled agent worker. The worker owns a stdio `codex app-server` connection for one turn. It initializes the protocol, starts or resumes a native thread, then starts a turn. The worker writes normalized `AgentEvent` lines to the turn output file. Completed text and reasoning items become text events; command and file-change items become tool events. Codex does not report monetary cost, so its result omits `total_cost_usd`.

The worker defaults to `workspace-write`, network access, and approval policy `never`. `approval_policy` and `approvals_reviewer` configure native approval behavior, including `auto_review`. It declines user-routed interactive requests. Shell configuration explicitly sets `NOEMATA_AGENT_SESSION_ID` and `NOEMATA_PROJECT_DIR`; shell environment filtering can otherwise remove inherited variables. SIGTERM requests `turn/interrupt`, waits up to five seconds, then closes the connection and terminates its process group.

## Identity

The panel creates a UUID for each new session and each prompt. Session IDs and message IDs name files, so the server accepts only UUIDs.

`POST /internal/agent/prompt` sends `provider`, `session_id`, `message_id`, and `new_session`. The first accepted prompt atomically binds the conversation to its provider. Later prompts cannot change that provider, including requests with `new_session: true`. A repeated `message_id` is accepted without starting a second turn. The panel can retry a prompt after a failed request.

Claude Code rejects `--resume` for an unknown session and `--session-id` for an existing session. The server uses `--resume` after Claude Code stores the session. This applies when the panel did not create the session ID or when a turn wrote its `init` message. For a session the panel created, `new_session` on the first prompt writes a `created` marker. If the first queued prompt is removed before its turn starts, the next prompt creates the session.

Codex assigns its own thread UUID. The worker stores it in `codex-thread` before starting the first turn and resumes that thread for subsequent turns. The prompt's message ID is sent as `clientUserMessageId`. Browser events always use the Noemata conversation ID.

## State on disk

```
.data/agent/
  sessions/<session_id>/
    provider                   immutable provider ID
    codex-thread               native Codex thread ID, after thread/start
    codex-title                title set on the Codex thread
    created                    present when the panel created the session ID
    queue/<message_id>.json    a prompt whose turn has not started
    images/<uuid>.<ext>        an image attached to a prompt
    turn-<n>.message.json      the prompt for turn n
    turn-<n>.input.jsonl       the user message that turn n reads from stdin
    turn-<n>.jsonl             output of turn n
    turn-<n>.pid               PID and start time of the process that runs turn n
    turn-<n>.stopped           present when the user stopped turn n
    title                      a title that the provider has not stored yet
```

A message file holds the message ID, prompt text, model, thinking and effort options, and the time the server accepted the prompt. Claude Code stores each session transcript under `~/.claude/projects/`.

The PID file holds the PID and the process start time. A turn's process is alive when a process with that PID exists and has that start time. The server reads the start time from `/proc/<pid>/stat` on Linux and from `ps` elsewhere.

The server derives session status from these files. `AgentSessions` caches ended turn states in memory because an ended turn's state does not change.

| Status        | Condition                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------- |
| `running`     | The latest turn's process is alive.                                                                 |
| `queued`      | No turn is running, and the queue contains a prompt.                                                |
| `interrupted` | The queue is empty, the latest turn's process ended without a result, and the user did not stop it. |
| `external`    | None of the conditions above apply, and an interactive Claude Code process holds the session.       |
| `idle`        | None of the conditions above apply.                                                                 |

Claude Code records each live process in `sessions/` under `CLAUDE_CONFIG_DIR` (default `~/.claude`) with its PID, session ID, and process start time. A session is `external` when an entry names a running process with that start time, such as a Claude Desktop tab, a terminal, or a background session. Linux compares the PID only, because `/proc` reports start times in another unit. The panel's own print-mode turns register too; their sessions are `running` before the registry is consulted. `AgentSessions` receives a `heldSessionIds(provider)` function from `createAPIServer`, which reads the registry from the `claudeConfigDir` option (tests pass an empty directory). The statuses route lists every held session, including one without a session directory here. The prompt route returns 409 for a held session, the queue does not start a held session's prompts, and the panel disables its composer. Prompting a held session would append a turn the other process cannot see; its next reply would fork the transcript. Codex threads have no live-session registry.

## API

| Route                                                                  | Behavior                                                                     |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `POST /internal/agent/prompt`                                          | Accepts a prompt and returns its message ID.                                 |
| `GET /internal/agent/sessions/{sessionId}/messages/{messageId}/events` | Streams events for one prompt's turn, starting at the beginning of the turn. |
| `POST /internal/agent/sessions/{sessionId}/stop`                       | Signals the running turn's process group and removes queued prompts.         |
| `GET /internal/agent/sessions/{sessionId}`                             | Returns stored events, status, and the running and queued prompts.           |
| `POST /internal/agent/sessions/{sessionId}/title`                      | Sets the title stored by the agent for the session.                          |
| `DELETE /internal/agent/sessions/{sessionId}`                          | Stops the running turn and deletes the session files and transcript.         |
| `GET /internal/agent/sessions`                                         | Lists stored sessions and sessions with a queued first prompt.               |
| `GET /internal/agent/session_statuses`                                 | Returns the status of each non-idle session.                                 |

The events route has no offset. If a stream ends early, the panel loads the session again. For a queued prompt, the stream starts when its turn starts. The stream is empty if the prompt was removed before its turn started.

While a turn runs, `GET /internal/agent/sessions/{sessionId}` returns stored events through the running prompt. Claude Code writes turn messages to its transcript while the turn runs. The events route returns those messages. The server finds the prompt by message ID and adds it to the event list if Claude Code has not stored it yet. The response includes queued prompts in `queued`.

The API returns prompts and session titles as stored by the agent, including any `<current_view>` block. The panel formats the prompt text when it renders.

## Panel

The panel keeps the transcript in memory. It displays each prompt when the user sends it and places the turn's events below the prompt as they arrive.

A prompt sent during a running turn appears below that turn's output. The panel follows one turn at a time. When a turn's stream ends, the panel opens the stream for the next prompt. The send button stops the running turn when the message box is empty.

When the panel opens a session, it renders stored events, follows the running prompt's turn, then follows queued prompts in order. If a stream ends before its turn, the panel reloads the session and resumes this sequence.

The prompt's message ID identifies the user event in both the live stream and stored session. The panel keeps the live transcript when a turn ends.

## Capabilities

The auth context lists each enabled provider's optional operations as `capabilities`, from the provider's turn adapter. Each provider has a browser driver under `apps/noemata-app/src/browser/components/agent_panel/drivers/<provider>/`, which the panel loads on demand with `React.lazy` when the provider is selected. The driver's `CapabilityControls` component receives the capabilities, the open session's ID, whether it has a stored turn, its polled status, and whether a turn is streaming, and renders a control for each capability it knows after the model and effort selectors. A provider without browser controls has no loader; Codex has none.

`open_in_desktop` is the only capability. Claude Code offers it when `agents.claude_code.open_in_desktop` is `true`. The control opens the active conversation through `claude://resume?session=<id>` from the browser, which hands the link to the operating system; Claude Desktop needs the transcript on the browser's machine. The control is disabled when the session has no stored turn, a turn runs or waits, or another process holds the session.

Claude Desktop reuses its session record when one exists; otherwise, it creates a record. Claude Desktop chooses the working directory and may check out a new worktree from the session's branch instead of using the panel's directory. Taking over a session rewrites its cached prompt prefix once because the system prompt and tool set differ between hosts.

## Model and effort

`GET /internal/agent/models?provider=<provider>` returns the selectable models, their supported effort levels, and the agent's default model when available. Claude Code supplies this data through `supportedModels()`. The SDK's `default` entry has a resolved model ID. The route uses the label of the option with the same resolved ID, or the resolved ID when no option matches. Codex supplies the catalog through paginated `model/list` requests. When the selected provider's `models` is configured, the route returns those options without a default model.

The composer offers provider, model, and effort selectors. Provider selection is locked after the first prompt. Each provider has a separate model catalog cache. The first model option selects the agent's default and omits `model` from the prompt. The effort selector lists the selected model's supported levels and is hidden when the model has no supported levels. Each provider defines its effort vocabulary and ordering. The shared effort type is serialized vocabulary only. The server rejects provider-incompatible effort before queueing and validates configured model subsets. The initial effort is `medium`. For each prompt, the panel uses the selected effort when the model supports it. Otherwise, the panel uses `medium` when supported or the model's first supported level. Claude Code's SDK does not report a default effort. The panel therefore sends an effort whenever the selected model supports one.

Prompts include the selected model and effort. Claude Code receives `--model` and `--effort`; Codex receives `model` and `effort` in `turn/start`. `default_effort` initializes the browser selection when no saved choice exists and supplies effort for API prompts that omit it, unless the selected configured model excludes that level. Explicit prompt effort takes precedence. Claude Code accepts `permission_mode`, defaulting to `auto`. Choosing Default explicitly restores the provider’s default model, including when resuming Codex threads.

Session detail returns the model and effort from the latest prompt. The panel restores that selection when it opens the session. A session without a prompt has no saved selection. The panel keeps its current selection when it opens that session with the same provider; a different provider resets the selection. The panel stores selections in `localStorage`; new sessions and browser reloads use the last saved selection. The selected provider's `default_model` applies when the browser has no saved selection for that provider. Switching providers resets the model and effort.

## Current view

The panel sends the current page title and route. When available, the prompt includes the open frame ID and parameters, active time range, path to the page's associated file, and path to the open notebook. The prompt contains file paths; the agent reads file contents from the server's disk.

The server appends the view as JSON in a `<current_view>` block at the end of the prompt. The block is part of the user message. The system prompt stays the same across turns, which keeps Claude Code's prompt cache valid.

The API stores the view section with the prompt. `agent_prompt_context.ts` in the specs package defines the format used by the server and panel. The panel separates the view section from the prompt text and displays the view title as `Viewing <title>`. A session resumed in a terminal includes the view section in its history.

The view describes the page as it appeared when the user sent the prompt. It does not include navigation that happens later in the turn.

The system prompt describes the current-view block and the `/@frames/<route path>` link format. The agent can return a Markdown link to a frame. Selecting the link opens the frame in the main view. The agent cannot change the main view or open a notebook in the side panel.

## Attached blocks

In inspect mode, **Add to chat** attaches each selected block's standalone JSON and screenshot to the next prompt. The page captures each block with `captureStandaloneBlock` in `agent` mode. The capture wraps the authored block in `@block/context` with the page's frame, absolute time range, enabled filters, and context values. Computed values, including queried tables, remain expressions in the capture.

The page also captures each block's rendered DOM as a PNG without the Noemata banner (`captureNodesImage`). The capture uses the display's `devicePixelRatio` when the image's longest edge is at most 2,048 device pixels. For a larger block, the scale is reduced to fit that edge, down to one device pixel per CSS pixel (`chatScreenshotDPR`). Each screenshot is named `<title>.png`.

`AgentAttachments` stores each block and its screenshot as one attachment. The page adds attachments after all screenshot captures settle. The composer shows a block with a screenshot as a removable thumbnail labelled with the block title; a block without a screenshot appears as a removable chip. Screenshots count toward the image size limit below. If capture fails or the screenshot exceeds the limit, the block is attached without a screenshot. Sending a prompt includes blocks in `blocks` and screenshots in `images`, then clears the attachments. Each screenshot is named `<title>.png`.

The server adds the block array in an `<attached_blocks>` section before `<current_view>`. Each entry contains the block title, defining file and line, frame ID, standalone JSON, and capture warnings. The panel instructions tell the agent to save the JSON to a file, then run `noemata run <frame_instance_id> --page <file>` or `noemata screenshot <frame_instance_id> --page <file>`. The transcript displays `Attached <titles>` under the prompt.

## Attached images

The composer accepts pasted and dropped PNG, JPEG, GIF, and WebP files. The panel reads each file as base64 and sends the image data in the prompt request's `images` field. The combined base64 data is limited to 6,000,000 characters per prompt. The API accepts an 8 MB JSON body.

The server writes each image to `images/<uuid>.<ext>` in the session directory. The queued message stores each image's name, media type, and absolute path. When the turn starts, the server reads the image files and places their image content before the prompt text in the turn input. The prompt text includes an `<attached_images>` JSON section with the stored paths. The section appears before `<attached_blocks>` and `<current_view>`.

Claude Code stores image content in its transcript. The API returns the content in the `images` field of stored `user` events. The panel displays each image below the prompt. Before a queued turn starts, the transcript lists the image names in an `Attached …` note.

## Concurrency

`agents.<provider>.max_concurrent_turns` (default `4`) limits each provider's live turn processes. The server writes every prompt to a queue file before starting its turn. A prompt starts when a turn slot is free and its session has no running turn. Prompts in a session run in the order the server accepted them. The server starts sessions in order of their oldest queued prompt. A queue loop checks for available slots every 500 ms. A restarted server starts the loop again.

To start a turn, the server hard-links its queue file to `turn-<n>.message.json`, then removes the queue file. The link fails if the queue file was removed or another server claimed turn index `n`. The server claims the message immediately before spawning the process. A stop request removes a queued file or signals the running process. Each claim uses that prompt's queue file.

If a process cannot start, the server keeps the message file and writes the error to the turn's events file. The session status is `interrupted`.

## Lifecycle

- **Server restart:** Running turns continue. The new server starts queued prompts.
- **`noemata compose stop` and `noemata compose kill`:** Both commands stop the project's running turns and remove queued prompts.

## Commands

The composer handles `/clear`. Other slash commands are sent to the agent as prompt text.

`/clear` resets the panel without sending a prompt. The next prompt starts a new session. Running and queued turns on the previous session continue, and that session remains in the picker. Text after `/clear` sets the previous session's title through `POST /internal/agent/sessions/{sessionId}/title`. When Claude Code has no transcript for the session, the server writes the title to the `title` file in the session directory. The session list and session detail routes return that title. Each of those routes sets the title in Claude Code and removes the file once the transcript exists.

## Deletion

On confirmation, the panel clears and sends the DELETE request after earlier prompt requests settle. The request has no abort signal. It continues if the panel unmounts.

The server removes queued prompts and sends the stop signal used by the stop route. It waits up to 10 seconds for the turn process to exit before deleting files the process may still be writing. If the process is still running at the deadline, the server responds 409. The server has already removed the queued prompts; the session files and transcript remain. After the process exits, the server removes the session directory under `.data/agent/sessions/` and asks the Claude Code SDK to delete the transcript. Deletion succeeds when the session directory or transcript is missing.

The session picker lists Claude Code sessions from the working directory, including sessions started in a terminal. Deleting a session also removes its Claude Code transcript.

## Provider read process

The Claude Agent SDK lists models and sessions, reads session transcripts, and deletes transcripts. `AgentReadProcess` includes the provider ID in each request and runs each operation in a Node process that loads its driver and SDK, writes one JSON response, and exits. The development entry script is `agent_reads.ts`; the production entry script is `agent_reads.mjs`. The API server does not load the SDK.

## Memory

Measurements from macOS with Claude Code 2.1.260:

| State                  | Server process |                                              Outside the server |
| ---------------------- | -------------: | --------------------------------------------------------------: |
| No agent use           |              0 |                                                               0 |
| Running turn           |        about 0 | 280 MB, plus 145 MB for this repository's Playwright MCP server |
| Idle or queued session |              0 |                                                               0 |

Loading the SDK in the server uses 27 MB of RSS. Terminating a worker thread that loaded the SDK does not release that memory.

## Verified behavior

Tested with Claude Code 2.1.260:

- A detached CLI process whose stdout went to a file completed its turn after its parent received `SIGKILL` 200 ms after the process started.
- Sending `SIGTERM` to a turn running a `Bash` command ends the command. Claude Code runs the command in its own process group and ends it after receiving the signal.
- A turn with one attached block ran `noemata run <frame_id> --page <file>` without errors. The result matched the page for a queried table and the `ServiceName = 'checkout'` filter.
- A turn with a `<current_view>` block named the open page and returned a `/@frames/…` link that preserved the time range.
- Claude Code stored a prompt under the `uuid` of the `stream-json` user message. Assistant messages in `stream-json` output use the same UUIDs as the stored session.
- `--resume` fails with “No conversation found” for an unknown session ID. `--session-id` fails with “already in use” for a stored session ID.
- Three prompts sent at once to a new session ran in send order. The first created the session; the next two resumed it.
- A session run with `--print` has no generated title. The SDK reports the last prompt as the session summary.

## Not implemented

- **Interrupted turns:** The session picker marks an interrupted session. The panel has no action to resume it. `CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1` may continue the turn on resume; this has not been tested with a detached process.
- **Retention:** The server keeps session directories under `.data/agent/` until a user deletes the session.
- **Stop escalation:** Stop sends `SIGTERM`. A process that does not exit keeps the session running, holds a turn slot, and blocks queued prompts until someone kills the process.
- **Removing one queued prompt:** Stop removes every queued prompt in the session.

## Follow-up: file changes and commands in the transcript

This section is a design note. Nothing in it is implemented.

The transcript shows a turn's tool calls. It does not show which files changed during the turn, or which `noemata` CLI commands the agent ran and how they ended. Both should appear in the transcript, sent by the server in the message events stream.

### File changes

Two sources report a change:

- **Tool calls.** The `Edit` and `Write` tool calls in the turn's output name the file they change. The cause is known. A change made by a `Bash` command, the `noemata` CLI, or a formatter is not reported.
- **The file watcher.** The server watches a draft on disk through `WatcherPool`, and `change_event_stream.ts` sends the changed paths to the browser. The watcher reports every change under the draft root. It does not report what caused a change. It reports nothing outside the draft root, and the agent's `cwd` can be a directory above it.

Proposed design:

- The server subscribes to the watcher while a turn runs, whether or not a tab follows the turn. It appends each change to `turn-<n>.changes.jsonl` with the path, the kind of change, and the size of the turn's events file at that time.
- The message events route merges the changes into the stream as `file_change` events. The recorded size of the events file places a change between the same two events on every replay.
- A change whose path matches an `Edit` or `Write` tool call of the turn is attributed to that call. A change that a CLI invocation reports (see below) is attributed to that invocation. Any other change is shown as a change during the turn, with no cause.

Open problems:

- **Concurrent turns and the user's own edits.** A change with no known cause falls in the time window of every running turn. It cannot be assigned to one of them. The transcript of each running turn would show it.
- **Server restarts.** The watcher misses the changes made while the server is down, and the turn keeps running. A snapshot covers the gap: record the draft's file hashes when the turn starts, and compare them when the turn ends or the server starts. The comparison gives the turn's net change and no position in the transcript.
- **Files outside the draft root.** These need a second watcher on the agent's `cwd`, or stay unreported.

### CLI invocations

The agent runs the `noemata` CLI through the `Bash` tool. Four ways to learn about an invocation:

| Option                   | How it works                                                                                                                                       | Limits                                                                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Environment variable     | The server starts the turn with the path of a log file in its environment. The CLI appends a record to that file when it starts and when it exits. | Covers the `noemata` CLI only.                                                                                                   |
| Parent PIDs              | The CLI or the server walks the parent PIDs of an invocation up to the turn's PID.                                                                 | Needs `ps` on every invocation. The chain breaks when a command detaches from its parent.                                        |
| Parsing the `Bash` input | The server reads the command string of each `Bash` tool call.                                                                                      | The CLI can run through `pnpm`, a script, an alias, or a `&&` chain. The string holds no exit status for one command of a chain. |
| Telemetry                | The CLI's spans reach ClickHouse through the collector.                                                                                            | Depends on the collector and ClickHouse, and arrives late.                                                                       |

Recommended: the environment variable. Claude Code 2.1.260 passes its environment to the commands that the `Bash` tool runs: a variable set on the Claude Code process was present in a script that the tool ran. The CLI therefore needs no PID and no parsing to find its turn.

- The server sets `NOEMATA_AGENT_TURN_LOG` to `turn-<n>.commands.jsonl` when it spawns a turn.
- The CLI appends a start record with its arguments, working directory, and PID, and an exit record with the exit code and the duration. A command that writes files, such as `publish` or `integration reinstall`, lists them in its exit record.
- The message events route merges the records into the stream as `command` events, placed by the size of the events file as for file changes.
- The files in an exit record attribute the watcher's changes for those paths to the invocation.

The log file needs no running server, so an invocation is recorded while the server restarts.

Open problems:

- **Linking an invocation to its `Bash` tool call.** The command's environment holds no tool call ID. An invocation can be matched to the tool call whose start and result enclose its start time. Two `Bash` calls that run at once make the match ambiguous.
- **Commands other than the `noemata` CLI.** They appear as `Bash` tool calls only. Parsing the command string could label them, with the limits in the table.
- **Which process wrote a file.** Neither PIDs nor the watcher answer this. It needs operating system tracing, which is out of scope.

## Rejected alternatives

- **Turns in the server process:** A server restart ends each turn. The server also retains the SDK's memory.
- **A separate agent host process for SDK queries:** This process survives server restarts, but requires a socket protocol and a separate lifecycle. It also uses about 100 MB while a session is in use.
- **Claude Code background sessions (`claude --bg`):** These sessions are interactive and do not produce `stream-json` output.
- **`LocalCoordinator` for starting turns:** The hard-link claim starts each prompt once across server processes without another store. A lease for a running session would require renewal, while detached turns continue during server restarts.
- **Matching prompts by text:** Identical prompts cannot be distinguished by text alone. This can hide the answer to an earlier prompt.
- **Removing the view block on the server:** Removing it would make the API response differ from the stored transcript.
- **Tools that run in the browser:** These tools require an open tab. Supporting them would require a loopback MCP endpoint, a `PreToolUse` hook to defer calls while no tab is open, and a second process to continue deferred calls. Current-view context gives the agent page details; frame links let the user navigate from a reply.

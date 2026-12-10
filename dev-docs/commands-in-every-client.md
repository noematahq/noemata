# Commands in every client

Commands that read or change deployment files or database state use one
implementation in the CLI and browser. The starting client runs the command.
For browser runs, the server performs secret reads and database writes under a
user's grants. The CLI writes to the database directly with the same code.
Commands that manage the local machine run in the CLI.

## Current state

- `@noemata/commands` defines specs, `CommandIO`, and `CommandRegistry`. The CLI
  (`registered_commands.ts`), the API server (`server_commands.ts`), and the
  browser (`create_browser_command_registry.ts`) each register the shared specs
  with their own host.
- All three registries contain list, enable, disable, create, and
  `resource analyze`. The CLI also registers `publish`, `status`, and
  `publish preview`. The server registers `secret set`. The browser registers
  `secret set`, `status`, `publish preview`, and `publish`.
- `publish` is the shared phased command `publishCommand`
  (`packages/deployment/src/publication/publish_command.ts`). The CLI runs it
  on the checkout with in-process operations, and the browser runs it with
  `PublicationAPI`. `noemata publish --restore-head` keeps its own CLI entry
  point.
- The browser runs list, enable, disable, create, and `secret set` against its
  workspace. It runs `resource analyze` and commands at other revisions on the
  server through `createServerCommand`. `publish`, `publish preview`, and
  `status` call deployment routes through `PublicationAPI`.
- Outside the terminal and the Publish page, every `CommandIO` uses
  `createNonInteractiveCommandIO`. Browser and server prompts use their
  unattended answer or abort with a message naming the required flag.
- CLI entry points outside the registry call clack directly. `noemata publish`
  prints validation findings, the resource plan, and alert retirements with
  clack reporters. Its progress and prompts use `CommandIO`.
- The Publish page runs `publishCommand` in a `CommandRun` and shows it in
  `CommandRunFlyout`, so it asks about table adoption and a required-version
  bump the bar did not confirm. `WorkspaceDraftProvider` reads the run's
  outcome for the page's banner.

## Design

### Where a command runs

- A command implementation lives in a shared package and reads
  `context.host` without importing a host.
- A host provides a workspace and **operations**. A workspace contains a frame
  store and the working directory it reads. An operation writes the deployment
  or database, or reads a secret. Examples include publishing, resolving,
  installing or pruning resources, setting or deleting a secret, testing a
  connector, and migrating the deployment.
- The browser host's workspace is `[draft, deployment@served]`. Its operations
  call server routes. The CLI host's workspace is the checkout. Its operations
  run in-process and write to the database directly.
- A domain interface declares its operations. `PublicationOperations`, for
  example, declares `publish`, `preview`, `status`, and `resolve`.
  `PublicationAPI` implements that interface in the browser. The CLI and server
  routes use the same in-process implementation; each route exposes an
  operation over HTTP.
- The CLI and the server construct the in-process implementation with different
  credentials. The server runs an operation under the requesting user's
  database grants. The CLI runs it with the project's database account and
  local credential key. The operation code does not branch on the caller.
- `createServerCommand` handles runs at revisions other than the workspace's
  revision. It also handles `resource analyze`, which needs the server's
  database driver.

### Questions, then commit

- **A command writes nothing until the user has answered every question.**
  Every command has two phases. The question phase asks and reads; it returns
  a commit, or a result when there is nothing to apply. The commit applies the
  answers and cannot ask.
- `PhasedCommand` in `packages/commands/src/command_phases.ts` defines the
  shared contract. The question phase receives the arguments, `CommandIO`, and
  read operations. The commit receives write operations and `CommandOutput`,
  which has no prompts. A retained question-phase `io` rejects prompts after
  the commit starts with `CommandInputError`.
- `runPhasedCommand` runs the question phase once, then its commit.
  `phasedRun` adapts a phased command and its operations to a registry
  function. The browser's `CommandRun` repeats the question phase when the
  user changes an answer.
- Read operations must not change the deployment or database. Planning a
  publication is a read; publishing is a write.
- Because the question phase only reads, a client can run it again. The
  browser does so when the user changes an answer.

### Dry runs and approvals

- **A dry run asks the same questions as a run without `--dry-run`, refuses
  what that run refuses, and returns its plan instead of committing it.** Every
  command and operation with a dry-run option follows this rule.
- Operations do not prompt. A publication without `adopt_tables` refuses to
  adopt a table (`TableAdoptionRequiredError`), and one without
  `bump_required_version` refuses to raise the required version
  (`RequiredVersionBumpRefusedError`), in a dry run too.
- Scripted runs and workflows pass approvals as request options.
- In the question phase, a command plans with every approval granted and asks
  about each requirement its arguments do not approve.
  `PublishResponse` reports adoptions in `resources.adoptions` and a required
  version change in `required_version_bump`. The question phase plans once.
- The commit sends only approvals the user gave. If a new adoption appears
  after a plan that did not approve it, the commit refuses and the run fails.
- The server keeps no state between attempts. Prompts occur outside the lock.
  Each attempt replans and checks the head with compare-and-swap.
- The approval of the commit itself, such as the `Apply …?` question of
  `noemata upgrade` and its `--yes`, has no dry-run counterpart. The dry run
  shows the plan in place of that question.
- `noemata upgrade --dry-run` requires `--confirm-workflows-stopped` whenever
  the upgrade does, and asks about adoptions in a terminal.
- A dry run doesn't take the resource installation lease. It succeeds while
  another process installs resources, and the run then fails with
  `ResourceInstallLockedError`. A dry run doesn't prove the write grants of
  Noemata storage DDL or of the file store.

### Prompts and output in the browser

- The terminal renders command prompts with clack. The browser renders prompts
  and command output in a transcript flyout.
- Browser runs from the command center or a page such as Publish use
  `CommandRunTranscript` (`apps/noemata-app/src/browser/commands/run/`) as
  interactive `CommandIO`. The flyout shows `intro`, logs, progress, `note`
  (noematahq/noemata-internal#3324), and `outro` in order. The pending prompt appears
  as a form; answered prompts show their question and answer, with secrets masked.
- One prompt is pending at a time. The transcript validates an answer with the
  same `prompt_validation.ts` checks as the terminal and keeps the prompt
  pending when it refuses. Cancel, closing the flyout, or aborting the run's
  signal throws `CommandCancelledError` or the abort reason in the command.
- A pending prompt does not block the page. The user can keep working and
  return to the flyout.
- While the command asks its questions, clicking an answered prompt moves the
  form to it, and the entries after it fade. Saving makes `CommandRun` abort
  the attempt and run the question phase again.
- `CommandRun` remembers answers across attempts by question kind, message,
  and how often the command asked the same question before it.
  Questions up to the changed one take their remembered answers without
  asking. Later questions are asked with their remembered answer filled in. A
  question on a branch the change opened is asked empty, and switching back to
  an earlier branch fills its answers in again. A question whose wording
  depends on a changed answer is a new question.
- Answers can no longer change once the command commits.
- Closing the flyout while the user has answered or is answering questions
  asks to discard the answers. Closing while the command commits asks before
  stopping it.
- `@expr/command` uses non-interactive IO during rendering, so a render cannot
  ask questions.
- Commands return findings as JSON results, which pages present to the user.
- The Storybook stories `Commands/RunFlyout` run scripted publish, `secret set`,
  `workflow create`, every prompt kind, and a failed run. In `secret set` and
  `workflow create`, an answer decides which questions follow.

### Porting a command

1. Move the spec to a shared package. Represent each question as an option, and
   have the prompt's `nonInteractive` answer read that option.
2. Split the implementation into a shared command and the operations it calls.
   The command asks and reads in its question phase and writes only in its
   commit. It returns a typed result, and the CLI prints the report from it.
3. Register the spec in the CLI and browser registries, and in the server
   registry when another revision or `@expr/command` needs it.
4. Delete the command's clack calls and its `runCLICommand` entry point.

Commands that manage the local machine (`compose`, `up`, `down`, `kill`,
`server`, `tray`, `demo`, `worktree`, `ls`, `rm`, `screenshot`, and the
`integration` commands) move from clack to the terminal `CommandIO` and keep
their own entry points.

## Order

1. **`resolve`, `validate`, `test`.** Their operations exist as routes.
2. **`resource reinstall`, `prune`, `plan`, `status`.** New operations and
   routes that run under the requesting user's grants.
3. **`secret set`, `delete`, `status`, `connector test`.** `connector test`
   needs a new operation; the secret routes exist.
4. **`upgrade`.** Needs an operation that migrates the deployment. It is the
   largest step.
5. **`init` and `config`.** These stay CLI-only. Initializing a deployment can
   become an operation later.

## Open questions

- **Approval scope.** Approvals last for one run. A deployment setting for
  advance table-adoption approval is out of scope.

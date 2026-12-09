---
name: prose-rewrite
description: Review the current branch's full PR contents and rewrite its prose and PR description to follow `.agents/styles/prose.md`. Use during the Prose gate of `/quality-gates`, before `gh pr create` or `gh pr edit`, or when asked to run Luna or rewrite prose. Skip the skill when the `codex` CLI is not installed.
---

# Prose rewrite with Luna

Luna reviews the branch's changes and relevant code, edits its prose, and
commits those edits in new commits in the current worktree. Existing commits
and their messages remain unchanged. Luna reads the shared style
[guide](../../../.agents/styles/prose.md) and its twelve
[before/after/why examples](../../../.agents/styles/prose-examples.md).
Use medium effort and focused code reads. Luna does not push.

## Steps

1. Skip this skill when `command -v codex` prints nothing. Apply
   `.agents/styles/prose.md` yourself.
2. Finish and commit the code changes first. The worktree must be clean so
   Luna can commit only its prose edits.
3. Put the current PR description in a file in the scratchpad directory. Record
   `git rev-parse HEAD`.
4. Run the command below with a 10-minute timeout.
5. Review Luna's commit and report. Confirm the commit with `git log` and inspect
   the working tree. Luna must commit its file edits; a returned diff or report
   does not confirm a commit. The calling agent completes `/quality-gates` before
   pushing or updating the PR. Pass the rewritten PR description to
   `gh pr create --body-file` or `gh pr edit --body-file` unchanged.

   `git merge-base --is-ancestor <recorded HEAD> HEAD` must exit 0. A non-zero
   exit means Luna rewrote existing commits. Report the rewrite to the user
   before pushing.

6. Resolve material uncertainties in the report before publishing. Complete the
   quality-gate review and run `pnpm gates:mark` after the last commit.

If the command exits with an error, report the error and apply
`.agents/styles/prose.md` yourself.

## Preserve Luna's changes

Leave Luna's prose edits and PR description unchanged. Review the output for
factual accuracy. Report inaccuracies to the user with the sentence and
evidence, then let the user decide how to proceed.

## Command

```bash
{
  cat .claude/skills/prose-rewrite/prompt.md
  echo "Base: ${NOEMATA_PRE_PUSH_BASE:-origin/main}"
  echo "Draft files (role=absolute path): <role>=<path>, or none"
} | codex exec - \
  -m gpt-6-luna \
  -c service_tier='"fast"' \
  -c model_reasoning_effort='"medium"' \
  -c web_search='"disabled"' \
  -s workspace-write \
  --ephemeral \
  -C "$(git rev-parse --show-toplevel)" \
  --add-dir "$(git rev-parse --show-toplevel)/.agents" \
  --add-dir "$(git rev-parse --absolute-git-dir)" \
  --add-dir "$(git rev-parse --path-format=absolute --git-common-dir)" \
  --add-dir "<scratchpad directory>" \
  -o "<scratchpad directory>/luna-report.md"
```

The command gives Luna write access to four directories besides the worktree:

- The worktree's `.agents/` directory, so Luna can edit changed skills and style
  guides. Codex CLI 0.160.0 on macOS made `.agents/` read-only under
  `workspace-write` unless the directory was passed to `--add-dir`.
- The worktree's Git directory and the common Git directory, so Luna can
  create a commit for prose edits.
- The scratchpad, for draft files and the report.

The command writes Luna's report to `luna-report.md`.

## Requirements

- Codex CLI 0.159 or later, signed in with a ChatGPT account. Earlier versions
  reject `gpt-6-luna`. Run `codex update` to install the latest version.
- The `workspace-write` sandbox limits edits to the worktree and the directories
  passed to `--add-dir`. The Git directory and common directory are required for
  commits in linked worktrees.

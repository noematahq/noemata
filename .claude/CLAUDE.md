@../AGENTS.md

# Claude Code

- Claude Desktop worktrees normally live under `.claude/worktrees/`, and `$CLAUDE_PROJECT_DIR` points at the checkout the session uses. Keep every edit and command inside that checkout.
- Invoke shared skills with Claude Code's `/skill-name` syntax, including `/quality-gates` before a push or PR update, followed by `pnpm gates:mark` once its fixes are committed.
- Run `/prose-rewrite` during the Prose gate in `/quality-gates` and before creating or editing a PR. The skill uses the `codex` CLI to have GPT-6-Luna read the branch's code, review the full PR contents, rewrite prose in changed files and the PR description, and commit its prose edits in new commits. Skip the skill when `codex` is not installed.
- `.claude/settings.json`, `.claude/hooks/`, and `.claude/output-styles/` contain Claude Code-specific configuration. Shared instructions, skill bodies, and prose rules live under `AGENTS.md` and `.agents/`.

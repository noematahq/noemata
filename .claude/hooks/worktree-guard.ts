#!/usr/bin/env node
/**
 * PreToolUse guard that keeps an agent confined to its worktree.
 *
 * When `$CLAUDE_PROJECT_DIR` is a worktree (i.e. it lives under
 * `.claude/worktrees/`), this hook blocks file edits whose resolved path
 * escapes the worktree and lands back in the canonical main tree, and denies
 * Bash commands and sub-agent spawns that reference the main tree directly.
 * The sub-agent tool is named `Agent` in current Claude Code and `Task` in
 * older builds, so both names are matched.
 *
 * Main-tree references are denied by default rather than prompting, because the
 * answer is almost always "use the worktree". To keep a deliberate escape hatch
 * without ever letting the agent self-approve, an explicit escalation marker
 * (`NOEMATA_ALLOW_MAIN_TREE=1`) downgrades the denial to an `ask`, so the user —
 * not the agent — remains the gatekeeper. The marker only escalates to a user
 * prompt; it never grants access on its own. Edit/Write/NotebookEdit have
 * nowhere to carry the marker (and editing the main checkout is the least
 * legitimate case), so they stay a hard deny.
 *
 * Paths outside the repo entirely (e.g. `/tmp`) are left alone — the goal is
 * only to stop accidental writes to the canonical main checkout.
 */
import { writeSync } from 'node:fs';
import { resolve, sep } from 'node:path';

const WORKTREE_SEGMENT = `${sep}.claude${sep}worktrees${sep}`;

/**
 * Explicit opt-in marker that downgrades a main-tree denial to an `ask`. For
 * Bash it doubles as a real (harmless, unused) env-var prefix
 * (`NOEMATA_ALLOW_MAIN_TREE=1 <cmd>`); for a sub-agent spawn it is a literal
 * sentinel placed in the prompt. Its only effect is to escalate to the user — it
 * never grants access by itself.
 */
const ESCALATION_MARKER = 'NOEMATA_ALLOW_MAIN_TREE=1';

function hasEscalationMarker(text: string): boolean {
  return text.includes(ESCALATION_MARKER);
}

function decide(decision: 'deny' | 'ask', reason: string): never {
  // Write synchronously before exiting: process.exit() does not wait for a
  // buffered process.stdout pipe write to flush, so an async write could be
  // truncated and the decision silently lost (failing open).
  writeSync(
    1,
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision,
        permissionDecisionReason: reason,
      },
    }),
  );
  process.exit(0);
}

function allow(): never {
  process.exit(0);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const raw = await readStdin();
const input = raw ? JSON.parse(raw) : {};
const toolName: string = input.tool_name ?? '';
const toolInput: Record<string, unknown> = input.tool_input ?? {};

const projectDir = process.env.CLAUDE_PROJECT_DIR;
if (!projectDir) {
  allow();
}

const worktreeIdx = projectDir!.indexOf(WORKTREE_SEGMENT);
// Not running in a worktree (main tree, or unexpected layout) — no restriction.
if (worktreeIdx === -1) {
  allow();
}

const worktreeRoot = projectDir!;
const mainTree = projectDir!.slice(0, worktreeIdx);

function isInside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent + sep);
}

/**
 * Characters that can continue a path segment. When one of these follows the
 * main-tree prefix, the match is a *sibling* directory that merely shares the
 * prefix (e.g. `<mainTree>-demo`), not the main tree itself.
 */
const SEGMENT_CONTINUATION = /^[\w.-]/;

/**
 * True when `text` names an absolute path in the canonical main tree that is
 * not inside the `.claude/worktrees/` area (i.e. a real main-checkout path,
 * not this or another worktree).
 */
function referencesMainTree(text: string): boolean {
  let idx = text.indexOf(mainTree);
  while (idx !== -1) {
    const after = text.slice(idx + mainTree.length);
    if (!SEGMENT_CONTINUATION.test(after) && !after.startsWith(WORKTREE_SEGMENT.slice(0, -1))) {
      return true;
    }
    idx = text.indexOf(mainTree, idx + mainTree.length);
  }
  return false;
}

const cwd: string = input.cwd ?? worktreeRoot;

if (toolName === 'Edit' || toolName === 'Write' || toolName === 'NotebookEdit') {
  const filePath = (toolInput.file_path ?? toolInput.notebook_path) as string | undefined;
  if (filePath) {
    const abs = resolve(cwd, filePath);
    // A path under another worktree (a sub-agent's, nested beside this one)
    // is not the main checkout, even though `$CLAUDE_PROJECT_DIR` still names
    // the parent session's worktree there.
    const worktreesArea = mainTree + WORKTREE_SEGMENT.slice(0, -1);
    if (!isInside(worktreeRoot, abs) && isInside(mainTree, abs) && !isInside(worktreesArea, abs)) {
      decide(
        'deny',
        `Blocked: ${abs} is in the main tree, outside this worktree (${worktreeRoot}). ` +
          `Edit the copy under the worktree instead.`,
      );
    }
  }
}

if (toolName === 'Bash') {
  const command = (toolInput.command as string | undefined) ?? '';
  if (referencesMainTree(command)) {
    if (hasEscalationMarker(command)) {
      decide(
        'ask',
        `Main-tree escalation requested (${ESCALATION_MARKER} set). This command ` +
          `operates on the main checkout (${mainTree}) instead of the worktree ` +
          `(${worktreeRoot}). Approve only if you intend to touch the main tree.`,
      );
    }
    decide(
      'deny',
      `Blocked: this command references the main tree (${mainTree}) rather than the ` +
        `worktree (${worktreeRoot}). Re-scope it to the worktree (relative paths or ` +
        `${worktreeRoot}) — that is almost always the fix, so do NOT reflexively retry. ` +
        `Only if you have a specific, user-confirmed reason to touch the main checkout, ` +
        `re-run prefixed with \`${ESCALATION_MARKER}\` to ask the user for confirmation; ` +
        `the marker only escalates to the user, it does not grant access.`,
    );
  }
}

if (toolName === 'Agent' || toolName === 'Task') {
  const prompt = (toolInput.prompt as string | undefined) ?? '';
  const description = (toolInput.description as string | undefined) ?? '';
  const text = `${prompt}\n${description}`;
  if (referencesMainTree(text)) {
    if (hasEscalationMarker(text)) {
      decide(
        'ask',
        `Main-tree escalation requested (${ESCALATION_MARKER} present in the sub-agent ` +
          `prompt). The prompt references the main checkout (${mainTree}) instead of the ` +
          `worktree (${worktreeRoot}). Approve only if the sub-agent must operate on the ` +
          `main tree.`,
      );
    }
    decide(
      'deny',
      `Blocked: this sub-agent prompt references the main tree (${mainTree}) rather than ` +
        `the worktree (${worktreeRoot}). Sub-agents must stay in the worktree — re-scope ` +
        `the prompt to ${worktreeRoot} or use relative paths, so do NOT reflexively retry. ` +
        `Only if you have a specific, user-confirmed reason, include \`${ESCALATION_MARKER}\` ` +
        `in the prompt to ask the user for confirmation; the marker only escalates to the ` +
        `user, it does not grant access.`,
    );
  }
}

allow();

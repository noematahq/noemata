import type { CommandPromptAnswer, CommandRunSnapshot } from './command_run_transcript.ts';

/**
 * Serializes a run as one line per entry followed by its status. Prompt lines
 * include the kind and state; pending prompts include their drafts.
 */
export function serializeCommandRun(snapshot: CommandRunSnapshot): string[] {
  const lines = snapshot.entries.map(({ content }) => {
    if ('intro' in content) {
      return `intro ${content.intro.title}`;
    }
    if ('outro' in content) {
      return `outro ${content.outro.message}`;
    }
    if ('note' in content) {
      return `note ${content.note.title}: ${content.note.message}`;
    }
    if ('log' in content) {
      return `${content.log.level} ${content.log.message}`;
    }
    if ('progress' in content) {
      const { message, current, total, stopped } = content.progress;
      return `progress ${message} ${current}/${total ?? '?'}${stopped === null ? '' : ` stopped: ${stopped}`}`;
    }
    const { request, state } = content.prompt;
    const kind = Object.keys(request).join('');
    const settled =
      'answered' in state
        ? `= ${state.answered.display}`
        : 'pending' in state
          ? `pending${state.pending.draft === null ? '' : ` draft ${serializeAnswer(state.pending.draft)}`}`
          : 'cancelled';
    return `prompt ${kind} ${settled}`;
  });
  return [...lines, `status ${Object.keys(snapshot.status).join('')}`];
}

/** Returns the pending prompt ID, or throws when no prompt is pending. */
export function pendingPromptId(source: { getSnapshot(): CommandRunSnapshot }): number {
  const entry = source
    .getSnapshot()
    .entries.find((item) => 'prompt' in item.content && 'pending' in item.content.prompt.state);
  if (entry === undefined) {
    throw new Error('No prompt is pending.');
  }
  return entry.id;
}

function serializeAnswer(answer: CommandPromptAnswer): string {
  return JSON.stringify(Object.values(answer)[0]);
}

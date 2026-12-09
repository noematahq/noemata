/**
 * How the per-edit frame-validation hook runs: `offline` validates the edited
 * frame and everything referencing it statically, `online` also renders them
 * against the live backend, `none` installs no hook.
 */
export type ValidateFramesMode = 'online' | 'offline' | 'none';

export const DEFAULT_VALIDATE_FRAMES_MODE: ValidateFramesMode = 'offline';

/** Claude Code hooks `noemata compose up` manages in the repository root's `.claude/settings.json`. */
export interface ClaudeCodeHooksSettings {
  validate_frames_on_edit?: ValidateFramesMode;
}

/** The `claude_code` entry under `integrations.installed`; see `settings.schema.json`. */
export interface ClaudeCodeSettings {
  redact_content?: boolean;
  hooks?: ClaudeCodeHooksSettings;
}

/**
 * Domain model for an agent session (Claude, Codex, …) consumed by
 * `@block/session` and rendered by `@element/session`.
 *
 * Each `SessionBlock` is one **content block** flattened from a message: a
 * message with text + two tool calls becomes three blocks sharing
 * `messageUuid`/`timestamp` and differing by `index`/`type`/`content`. This
 * mirrors the table `@block/session` projects from the database (column names
 * map 1:1), so the block is a thin column-mapper.
 *
 * `content` is intentionally `unknown`: the frame delivers the raw, parsed
 * provider content block (CEL/SQL can't synthesise nested objects), and the
 * renderer (`build_session.ts`) reads it tolerantly per `type` — accepting
 * both the canonical names (`{content}`, `{toolUseId}`) and the raw provider
 * names (`{text}`/`{thinking}`, `{id, input}`, `{tool_use_id, is_error}`).
 */

export type SessionRole = 'assistant' | 'user';

export type SessionContentType = 'text' | 'image' | 'tool_result' | 'thinking' | 'tool_use';

export const SESSION_CONTENT_TYPES: readonly SessionContentType[] = [
  'text',
  'image',
  'tool_result',
  'thinking',
  'tool_use',
];

/** A normalized image source. */
export interface ImageContent {
  kind: string;
  mediaType: string;
  data: string;
}

/** An item inside a `tool_result`'s content array. */
export type ContentPart = { type: 'text'; text: string } | { type: 'image'; source: ImageContent };

export interface SessionBlock {
  sessionId: string;
  messageUuid: string;
  /**
   * Groups blocks into one visible turn. Providers (e.g. Claude Code) split a
   * single API response across multiple rows — one per content block, each
   * duplicating the response-level usage — that all share a request id. When
   * absent, each `messageUuid` is its own turn.
   */
  requestId?: string;
  parentMessageUuid: string | null;
  timestamp: Date;
  index: number;
  role: SessionRole;
  type: SessionContentType;
  /** Raw or normalized provider content block; read tolerantly by the renderer. */
  content: unknown;
  stopReason?: string;
  /** Wall-clock duration of this block in milliseconds (e.g. a tool call). */
  duration?: number;
  /**
   * Per-reply token usage, computed in the frame query and broadcast identically
   * onto every block of the reply. A reply is the run of assistant API requests
   * between two user messages; each request's usage is counted once, input/output
   * summed across the reply, and cache reported as the peak (the context grows as
   * each tool round-trip re-reads it, so a sum would over-count it many-fold).
   */
  replyInputTokens?: number;
  replyOutputTokens?: number;
  replyCacheTokens?: number;
}

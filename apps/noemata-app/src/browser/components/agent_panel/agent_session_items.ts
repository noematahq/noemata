import type { ReactNode } from 'react';
import type { AgentFileChange } from '@noemata/specs/api/agent/agent_events.ts';
import type { SessionItem, SessionTurn } from '../elements/session/build_session.ts';

/** A session image's name and URL. */
export interface AgentSessionImage {
  /** File name, or an empty string when the image has no name. */
  name: string;
  src: string;
}

/** Returns the URL for `imageId` in `sessionId`. */
export function agentImageURL(sessionId: string, imageId: string): string {
  return `/internal/agent/sessions/${sessionId}/images/${imageId}`;
}

/** A `noemata` command that a tool call ran. */
export interface AgentCommandItem {
  kind: 'command';
  id: string;
  /** The command's arguments after the executable. */
  argv: string[];
  /** Exit code, or `null` while the command runs and when a signal ended it. */
  exitCode: number | null;
  /** Run time, or `null` when `exitCode` is `null`. */
  durationMs: number | null;
  /** The image that the command wrote. Absent when the command recorded none. */
  image?: AgentSessionImage;
}

/** An image sent with a prompt. */
export interface AgentPromptImageItem {
  kind: 'prompt_image';
  image: AgentSessionImage;
}

/** The draft files that changed while a turn ran. */
export interface AgentFileChangesItem {
  kind: 'file_changes';
  /** Position of the turn in its session, starting at 1. */
  turn: number;
  files: AgentFileChange[];
}

/** The item kinds that the agent panel adds to a transcript. */
export type AgentSessionItem = AgentCommandItem | AgentPromptImageItem | AgentFileChangesItem;

/** An item of the agent panel's transcript. */
export type AgentPanelItem = SessionItem<AgentSessionItem>;

/** A turn of the agent panel's transcript. */
export type AgentSessionTurn = SessionTurn<AgentSessionItem>;

/** Renders the difference that a turn made to one file. */
export type FileDiffRenderer = (turn: number, file: AgentFileChange) => ReactNode;

import type {
  ContentPart,
  ImageContent,
  SessionBlock,
  SessionRole,
} from '@noemata/frames/shared/blocks/nodes/blocks/session/session_types.ts';

/** A tool call paired with the result it eventually produced. */
interface ResolvedToolResult {
  isError: boolean;
  text: string;
}

/** The item kinds that every transcript can hold. */
export type CoreSessionItem =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  /** Context note displayed under a prompt. */
  | { kind: 'note'; text: string }
  | { kind: 'image'; image: ImageContent }
  | {
      kind: 'tool';
      name: string;
      summary: string;
      input: unknown;
      durationMs?: number;
      result?: ResolvedToolResult;
    };

/** An item kind that the transcript host adds and renders. */
export interface SessionItemExtension {
  /** A kind other than those of {@link CoreSessionItem}. */
  kind: string;
}

/** An item of a transcript. `Extra` holds item kinds added by the transcript host. */
export type SessionItem<Extra extends SessionItemExtension = never> = CoreSessionItem | Extra;

// A record, so the compiler requires an entry for every core kind.
const CORE_KINDS: Record<CoreSessionItem['kind'], true> = {
  text: true,
  thinking: true,
  note: true,
  image: true,
  tool: true,
};

/** Returns whether the session element renders `item`. */
export function isCoreSessionItem(
  item: SessionItem<SessionItemExtension>,
): item is CoreSessionItem {
  return item.kind in CORE_KINDS;
}

interface SessionTurnTokens {
  input?: number;
  output?: number;
  cacheRead?: number;
}

/**
 * The timestamp + token usage shown once at the end of a consecutive same-role
 * run, collapsing the per-request turns of one logical reply into a single foot.
 */
export interface SessionTurnFoot {
  timestamp: Date;
  tokens?: SessionTurnTokens;
}

/** One visible message in the transcript. */
export interface SessionTurn<Extra extends SessionItemExtension = never> {
  id: string;
  role: SessionRole;
  timestamp: Date;
  /**
   * Per-reply token usage (aggregated by the frame query, each request counted
   * once), broadcast identically onto every turn of a reply. The component shows
   * it once per consecutive same-role run, via {@link VisibleTurn.foot}.
   */
  tokens?: SessionTurnTokens;
  items: SessionItem<Extra>[];
}

/**
 * A turn in the conversation tree. `children` are the sibling *versions* that
 * fork off this turn (an edited/retried message produces more than one),
 * ordered staler → fresher so the last child is the live/newest branch.
 */
interface SessionNode {
  turn: SessionTurn;
  children: SessionNode[];
}

/** The reconstructed conversation. `roots` are the chronological backbone. */
export interface SessionTree {
  roots: SessionNode[];
}

/** Where a visible turn sits in a multi-version fork, for the switcher UI. */
export interface BranchCursor {
  /** Selection key — the parent turn id whose children are the versions. */
  key: string;
  /** Index of the shown version within its sibling group (0 = oldest). */
  index: number;
  /** Number of sibling versions. */
  count: number;
}

/** A turn on the currently-selected path, with its fork position if any. */
export interface VisibleTurn<Extra extends SessionItemExtension = never> {
  turn: SessionTurn<Extra>;
  branch?: BranchCursor;
  /**
   * Present only on the last turn of a consecutive same-role run in the
   * rendered path, collapsing a reply's per-request turns into one foot.
   */
  foot?: SessionTurnFoot;
}

interface GroupedTurn {
  key: string;
  role: SessionRole;
  timestamp: Date;
  /** `parentMessageUuid` of the turn's earliest message — its link upward. */
  entryParentUuid: string | null;
  blocks: SessionBlock[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function str(value: unknown): string {
  return value == null ? '' : String(value);
}

/** True when `a` is strictly earlier than `b` by (timestamp, index). */
function isEarlier(a: SessionBlock, b: SessionBlock): boolean {
  const ta = a.timestamp.getTime();
  const tb = b.timestamp.getTime();
  return ta !== tb ? ta < tb : a.index < b.index;
}

/**
 * Group blocks into turns. A provider may split one response across rows that
 * share a `requestId` (thinking + text + tool_use, each duplicating usage; a
 * whole agentic tool-loop can carry one id), so `requestId` is the turn key
 * when present, falling back to `messageUuid`.
 *
 * Returns the turns plus a `messageUuid → turnKey` index used to resolve each
 * turn's parent turn from its messages' `parentMessageUuid`.
 */
function groupIntoTurns(blocks: SessionBlock[]): {
  turns: GroupedTurn[];
  keyOfMessage: Map<string, string>;
} {
  const byKey = new Map<string, GroupedTurn>();
  const keyOfMessage = new Map<string, string>();
  const entryBlock = new Map<string, SessionBlock>();

  for (const block of blocks) {
    const key = block.requestId || block.messageUuid;
    keyOfMessage.set(block.messageUuid, key);

    let turn = byKey.get(key);
    if (!turn) {
      turn = {
        key,
        role: block.role,
        timestamp: block.timestamp,
        entryParentUuid: block.parentMessageUuid,
        blocks: [],
      };
      byKey.set(key, turn);
    }
    turn.blocks.push(block);
    if (block.timestamp < turn.timestamp) {
      turn.timestamp = block.timestamp;
    }

    const entry = entryBlock.get(key);
    if (!entry || isEarlier(block, entry)) {
      entryBlock.set(key, block);
    }
  }

  const turns = [...byKey.values()];
  for (const turn of turns) {
    turn.blocks.sort((a, b) => a.index - b.index);
    turn.entryParentUuid = entryBlock.get(turn.key)?.parentMessageUuid ?? null;
  }
  return { turns, keyOfMessage };
}

/** Plain text of a `text` block — tolerant to `{content}` or raw `{text}` / a bare string. */
function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (isRecord(content)) {
    return str(content.content ?? content.text);
  }
  return '';
}

/** Reasoning text of a `thinking` block — tolerant to `{content}` or raw `{thinking}`. */
function thinkingOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (isRecord(content)) {
    return str(content.content ?? content.thinking);
  }
  return '';
}

/**
 * A one-line preview of a tool's input for the collapsed header row.
 *
 * TODO: this is a deliberately generic stringify. Tools read best with bespoke
 * summaries (a Bash command, an edited file path, a query…), but that is
 * vendor- and tool-specific knowledge that doesn't belong here. Expose a way to
 * register tool-specific renderers/blocks keyed by tool name instead.
 */
function summarizeToolInput(input: unknown): string {
  if (input == null) {
    return '';
  }
  if (typeof input === 'string') {
    return input;
  }
  return JSON.stringify(input);
}

function imageOf(content: unknown): ImageContent {
  if (isRecord(content)) {
    const source = isRecord(content.source) ? content.source : content;
    return {
      kind: str(source.kind ?? source.type ?? 'image'),
      mediaType: str(source.mediaType ?? source.media_type),
      data: str(source.data),
    };
  }
  return { kind: 'image', mediaType: '', data: '' };
}

/** Tool-result text — tolerant to a bare string or an array of content parts. */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return (content as ContentPart[])
      .map((part) =>
        isRecord(part) && part.type === 'text'
          ? str(part.text)
          : `[${isRecord(part) ? str(part.type) : 'content'}]`,
      )
      .join('\n');
  }
  if (isRecord(content)) {
    return str(content.content ?? content.text);
  }
  return '';
}

function toToolItem(content: unknown, durationMs?: number): Extract<SessionItem, { kind: 'tool' }> {
  const record = isRecord(content) ? content : {};
  const input = record.input ?? record.content;
  return {
    kind: 'tool',
    name: str(record.name ?? 'tool'),
    summary: summarizeToolInput(input),
    input,
    durationMs,
  };
}

function toToolResult(content: unknown): { toolUseId: string; result: ResolvedToolResult } {
  const record = isRecord(content) ? content : {};
  return {
    toolUseId: str(record.toolUseId ?? record.tool_use_id),
    result: {
      isError: Boolean(record.isError ?? record.is_error),
      text: toolResultText(record.content),
    },
  };
}

function toolUseId(content: unknown): string {
  const record = isRecord(content) ? content : {};
  return str(record.toolUseId ?? record.id);
}

/**
 * The per-reply token usage carried (uniformly) on a turn's blocks — already
 * aggregated by the frame query (each request counted once, input/output summed
 * across the reply's requests, cache reported as peak context). Any block of the turn
 * carries the same figures, so the first is representative. All-zero means no
 * real API call (e.g. a synthetic "No response requested" message) → no usage.
 */
function replyTokens(blocks: SessionBlock[]): SessionTurnTokens | undefined {
  const block = blocks[0];
  if (!block) {
    return undefined;
  }
  const { replyInputTokens: input, replyOutputTokens: output, replyCacheTokens: cacheRead } = block;
  const hasAny = Boolean(input || output || cacheRead);
  return hasAny ? { input, output, cacheRead } : undefined;
}

/**
 * Render one grouped turn's blocks into the visible items, or `null` when the
 * turn carries nothing the reader sees (e.g. a user message holding only tool
 * results, which fold into the call above). Empty text / thinking blocks (e.g.
 * Codex encrypted reasoning) are dropped.
 */
function toTurn(
  group: GroupedTurn,
  resultsByToolUseId: Map<string, ResolvedToolResult>,
): SessionTurn | null {
  const items: SessionItem[] = [];
  for (const block of group.blocks) {
    switch (block.type) {
      case 'text': {
        const text = textOf(block.content);
        if (text) {
          items.push({ kind: 'text', text });
        }
        break;
      }
      case 'thinking': {
        const text = thinkingOf(block.content);
        if (text) {
          items.push({ kind: 'thinking', text });
        }
        break;
      }
      case 'image':
        items.push({ kind: 'image', image: imageOf(block.content) });
        break;
      case 'tool_use': {
        const item = toToolItem(block.content, block.duration);
        item.result = resultsByToolUseId.get(toolUseId(block.content));
        items.push(item);
        break;
      }
      case 'tool_result':
        // Folded into the matching tool call above.
        break;
    }
  }

  if (items.length === 0) {
    return null;
  }

  return {
    id: group.key,
    role: group.role,
    timestamp: group.timestamp,
    tokens: group.role === 'assistant' ? replyTokens(group.blocks) : undefined,
    items,
  };
}

/**
 * Resolve a turn's parent turn key. A turn links upward through its earliest
 * message's `parentMessageUuid`; we map that message back to its owning turn.
 * Returns `null` for a root (no parent, or a parent outside the dataset, or a
 * self-reference from a within-turn link).
 */
function parentKeyOf(group: GroupedTurn, keyOfMessage: Map<string, string>): string | null {
  const parentUuid = group.entryParentUuid;
  if (!parentUuid) {
    return null;
  }
  const parentKey = keyOfMessage.get(parentUuid);
  return parentKey && parentKey !== group.key ? parentKey : null;
}

/**
 * Climb past dropped (empty) turns so a visible turn re-parents onto its
 * nearest visible ancestor — otherwise folding a tool-result-only user message
 * out of the tree would orphan everything below it.
 */
function visibleParentKey(
  key: string,
  parentOf: Map<string, string | null>,
  visible: Set<string>,
): string | null {
  const seen = new Set<string>();
  let cur = parentOf.get(key) ?? null;
  while (cur && !visible.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    cur = parentOf.get(cur) ?? null;
  }
  return cur && visible.has(cur) ? cur : null;
}

/**
 * Reconstruct session blocks into the conversation TREE the component renders.
 *
 * Blocks are first grouped into turns by `requestId || messageUuid` (a single
 * response — or a whole agentic tool-loop — is split across rows sharing an
 * id). Tool calls (`tool_use`) are joined with their `tool_result` (on a later
 * user message) by tool-use id, so a call and its output render as one item;
 * a turn left with no visible items is dropped and its children re-parent onto
 * the nearest visible ancestor.
 *
 * Turns are then linked into a tree by `parentMessageUuid`: a node with more
 * than one child is a fork (a user edit or a retry produced sibling versions).
 * Siblings are ordered by the freshest timestamp anywhere in their subtree, so
 * the last child — and the path of last children from each root — is the live
 * conversation (the route to the most-recent leaf). The component defaults to
 * that path and offers a version switcher at each fork. Roots (turns with no
 * in-dataset parent) form a chronological backbone, oldest first.
 *
 * The timestamp + token foot is collapsed onto the last turn of each
 * consecutive same-role run in the rendered path (see {@link flattenSession}),
 * so a reply spanning several API requests reads as one turn between two user
 * messages. The token figures are the query's per-reply totals (aggregated
 * upstream, each request counted once), carried uniformly on every turn of the reply.
 *
 * TODO(sidechain + compaction): figure these out separately. Exclude (or nest
 * under their `Task` call) sidechain/subagent rows (`isSidechain`) — note the
 * "Command running in background" forks observed in real sessions are these,
 * not edits — and handle conversation compaction (a summary message whose
 * `subtype` marks the boundary, after which earlier turns are superseded).
 */
export function buildSession(blocks: SessionBlock[]): SessionTree {
  const resultsByToolUseId = new Map<string, ResolvedToolResult>();
  for (const block of blocks) {
    if (block.type === 'tool_result') {
      const { toolUseId: id, result } = toToolResult(block.content);
      if (id) {
        resultsByToolUseId.set(id, result);
      }
    }
  }

  const { turns, keyOfMessage } = groupIntoTurns(blocks);

  const turnByKey = new Map<string, SessionTurn>();
  const parentOf = new Map<string, string | null>();
  for (const group of turns) {
    parentOf.set(group.key, parentKeyOf(group, keyOfMessage));
    const turn = toTurn(group, resultsByToolUseId);
    if (turn) {
      turnByKey.set(group.key, turn);
    }
  }

  const visible = new Set(turnByKey.keys());
  const childrenOf = new Map<string, string[]>();
  const roots: string[] = [];
  for (const key of visible) {
    const parent = visibleParentKey(key, parentOf, visible);
    if (parent) {
      const siblings = childrenOf.get(parent);
      if (siblings) {
        siblings.push(key);
      } else {
        childrenOf.set(parent, [key]);
      }
    } else {
      roots.push(key);
    }
  }

  const freshest = freshestByKey(turnByKey, childrenOf);
  const ts = (key: string) => turnByKey.get(key)?.timestamp.getTime() ?? 0;
  const byFreshness = (a: string, b: string) => freshest(a) - freshest(b) || ts(a) - ts(b);

  const built = new Set<string>();
  const toNode = (key: string): SessionNode => {
    built.add(key);
    const children = (childrenOf.get(key) ?? [])
      .filter((child) => !built.has(child))
      .sort(byFreshness)
      .map(toNode);
    return { turn: turnByKey.get(key)!, children };
  };

  return { roots: roots.sort((a, b) => ts(a) - ts(b)).map(toNode) };
}

/**
 * Latest timestamp reachable from each turn (itself or any descendant), used to
 * rank sibling versions so the freshest branch is the default. Memoized over
 * the child graph with a cycle guard against malformed parent links.
 */
function freshestByKey(
  turnByKey: Map<string, SessionTurn>,
  childrenOf: Map<string, string[]>,
): (key: string) => number {
  const memo = new Map<string, number>();
  const stack = new Set<string>();
  const compute = (key: string): number => {
    const cached = memo.get(key);
    if (cached != null) {
      return cached;
    }
    if (stack.has(key)) {
      return turnByKey.get(key)?.timestamp.getTime() ?? 0;
    }
    stack.add(key);
    let value = turnByKey.get(key)?.timestamp.getTime() ?? 0;
    for (const child of childrenOf.get(key) ?? []) {
      value = Math.max(value, compute(child));
    }
    stack.delete(key);
    memo.set(key, value);
    return value;
  };
  return compute;
}

/**
 * Walk the tree into the linear path the component renders, following the
 * selected version at each fork (defaulting to the freshest, last sibling).
 * `selections` maps a fork's key (the parent turn id) to the chosen version
 * index; a turn that is one of several versions carries a `branch` cursor for
 * the switcher UI.
 *
 * The timestamp + token foot is then collapsed onto the last turn of each
 * consecutive same-role run (via {@link assignFeet}) — a reply's per-request
 * turns read as one, with the query's per-reply usage shown once.
 */
export function flattenSession(
  tree: SessionTree,
  selections: Record<string, number> = {},
): VisibleTurn[] {
  const path: VisibleTurn[] = [];
  const visit = (node: SessionNode, branch?: BranchCursor) => {
    path.push({ turn: node.turn, branch });
    const count = node.children.length;
    if (count === 0) {
      return;
    }
    const key = node.turn.id;
    const requested = selections[key] ?? count - 1;
    const index = Math.min(Math.max(requested, 0), count - 1);
    visit(node.children[index], count > 1 ? { key, index, count } : undefined);
  };
  for (const root of tree.roots) {
    visit(root);
  }
  assignFeet(path);
  return path;
}

/**
 * Wrap a flat, already-ordered run of turns as `VisibleTurn[]` for direct
 * rendering — no tree, no forks. Used by the live agent panel, whose
 * conversation is linear: every turn appends to the end. Feet are assigned
 * exactly as in {@link flattenSession}.
 */
export function toLinearVisibleTurns<Extra extends SessionItemExtension>(
  turns: SessionTurn<Extra>[],
): VisibleTurn<Extra>[] {
  const path: VisibleTurn<Extra>[] = turns.map((turn) => ({ turn }));
  assignFeet(path);
  return path;
}

/**
 * Collapse the foot onto the last turn of each consecutive same-role run in the
 * rendered path, matching the avatar grouping. The foot dates from the last
 * turn; its usage is that turn's per-reply total (uniform across the run, and
 * already `undefined` for user turns).
 */
function assignFeet(path: VisibleTurn<SessionItemExtension>[]): void {
  for (let start = 0; start < path.length;) {
    let end = start + 1;
    while (end < path.length && path[end].turn.role === path[start].turn.role) {
      end++;
    }
    const last = path[end - 1];
    last.foot = { timestamp: last.turn.timestamp, tokens: last.turn.tokens };
    start = end;
  }
}

/**
 * A turn's items with each run of consecutive steps folded into one entry.
 *
 * A run of one stays a bare `SessionItem`, so a lone tool call or thought
 * renders exactly as any other item; only a genuine run becomes a `step_group`,
 * which the transcript shows as a single collapsed row.
 */
export type GroupedItem<Extra extends SessionItemExtension = never> =
  { kind: 'item'; item: SessionItem<Extra> } | { kind: 'step_group'; steps: StepItem<Extra>[] };

/** The `tool` arm of {@link SessionItem}, named so a group can hold a list of them. */
export type ToolItemData = Extract<CoreSessionItem, { kind: 'tool' }>;

/** The core items a group folds: the assistant's work between two pieces of prose. */
export type StepItemData = Extract<CoreSessionItem, { kind: 'tool' | 'thinking' }>;

/** An item a group folds: a core step, or a host item whose kind the host marks as a step. */
export type StepItem<Extra extends SessionItemExtension = never> = StepItemData | Extra;

/**
 * Fold consecutive tool calls, thinking, and host items whose kind is in
 * `extraStepKinds` into groups, leaving everything else in place and in order.
 *
 * Tool calls and thinking fold together because they are the same thing to a
 * reader: the work between two pieces of prose. Splitting the run wherever the
 * assistant thought mid-chain would scatter one sequence of steps across
 * several rows.
 */
export function groupSessionItems<Extra extends SessionItemExtension>(
  items: SessionItem<Extra>[],
  extraStepKinds: ReadonlySet<string>,
): GroupedItem<Extra>[] {
  const isStep = (item: SessionItem<Extra>): item is StepItem<Extra> =>
    isCoreSessionItem(item)
      ? item.kind === 'tool' || item.kind === 'thinking'
      : extraStepKinds.has(item.kind);
  const grouped: GroupedItem<Extra>[] = [];
  for (let i = 0; i < items.length;) {
    const item = items[i];
    if (!isStep(item)) {
      grouped.push({ kind: 'item', item });
      i += 1;
      continue;
    }
    const steps: StepItem<Extra>[] = [item];
    let end = i + 1;
    while (end < items.length) {
      const next = items[end];
      if (!isStep(next)) {
        break;
      }
      steps.push(next);
      end += 1;
    }
    grouped.push(
      steps.length === 1 ? { kind: 'item', item: steps[0] } : { kind: 'step_group', steps },
    );
    i = end;
  }
  return grouped;
}

/**
 * What the collapsed row reports: each kind it holds, counted, in the order a
 * reader scans for them. A kind the run has none of is left out, so a run of
 * calls alone reads as calls and one of thinking alone as thoughts.
 */
export function countLabel(tools: number, thoughts: number): string {
  const parts: string[] = [];
  if (tools > 0) {
    parts.push(`${tools} tool call${tools === 1 ? '' : 's'}`);
  }
  if (thoughts > 0) {
    parts.push(`${thoughts} thought${thoughts === 1 ? '' : 's'}`);
  }
  return parts.join(' · ');
}
